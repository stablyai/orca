import { spawn } from 'node:child_process'
import { chmod, copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { scanCodexLeaseProcesses } from './codex-shared-lease-process-scan'
import { CodexSharedServer } from './codex-shared-server'
import { launch } from './codex-shared-server-pool-fixture'
import { stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'

const ENV = 'ORCA_CODEX_SHARED_LEASE'
const groups: number[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const group of groups.splice(0)) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** A shell under the launcher's name stands in for it (the scan reads only the launcher's subtree);
 *  `; :` keeps each tagged shell as its command's parent. */
async function fakeLauncher(script: string): Promise<{ pid: number; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-lease-scan-'))
  dirs.push(dir)
  const launcherPath = join(dir, 'orca-provider-exec')
  await copyFile('/bin/sh', launcherPath)
  await chmod(launcherPath, 0o755)
  const launcher = spawn(launcherPath, ['-c', script], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SCAN_DIR: dir },
    stdio: 'ignore',
    detached: true
  })
  groups.push(launcher.pid!)
  return { pid: launcher.pid!, dir }
}

/** A shared server bound to `pid` with no injected sweep so release runs `codexLeaseProcessesGone`. */
async function serverForRealScan(pid: number): Promise<CodexSharedServer> {
  const connection: CodexAppServerConnection = {
    pid,
    closed: false,
    closeResult: null,
    request: async (method, _params, options) => {
      const result =
        method === 'thread/loaded/list' || method === 'thread/backgroundTerminals/list'
          ? { data: [], nextCursor: null }
          : {}
      options?.onReply?.(result)
      return result
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }
  const server = new CodexSharedServer(
    { key: `scan-${pid}`, launch: launch(), chatEnv: {} },
    () => {},
    async () => connection
  )
  await server.ready
  Object.assign(server.physicalConnection!, { relay: { reattached: true } })
  return server
}

// macOS hides Apple binaries' environments and scans only under the server, so the real-process
// check runs where every own-user process is readable.
describe.skipIf(process.platform !== 'linux')('shared Codex lease process scan', () => {
  it('finds a process by the lease tag in its environment, never by the same text in its arguments', async () => {
    const lease = `lease-${process.pid}-${Date.now()}`
    const { pid: launcher } = await fakeLauncher(
      `${ENV}=${lease} /bin/sleep 30 & ${ENV}=someone-else /bin/sh -c 'sleep 30; :' ${ENV}=${lease} & wait`
    )
    const scan = () => scanCodexLeaseProcesses(ENV, launcher)
    await expect.poll(async () => (await scan())?.tagged('someone-else').length ?? 0).toBe(2)
    expect((await scan())?.tagged(lease)).toHaveLength(1)
  })

  it('attributes a command that cleared its environment to the chat whose command started it', async () => {
    const lease = `lease-${process.pid}-${Date.now()}`
    const { pid: launcherPid } = await fakeLauncher(
      `${ENV}=${lease} /bin/sh -c 'env -i /bin/sleep 30; :' & wait`
    )
    const tagged = async (): Promise<number> =>
      (await scanCodexLeaseProcesses(ENV, launcherPid))?.tagged(lease).length ?? 0
    // The tagged shell and the untagged sleep under it.
    await expect.poll(tagged).toBe(2)
  })

  it('refuses kept-chat delete on live tagged survivors, unbounded servers, and untagged launcher orphans', async () => {
    const workload = `lease-delete-${process.pid}-${Date.now()}`
    const { pid: launcherPid } = await fakeLauncher(
      `${ENV}=${workload} /bin/sleep 30 & ${ENV}=other-lease /bin/sleep 30 & wait`
    )
    await expect
      .poll(
        async () => (await scanCodexLeaseProcesses(ENV, launcherPid))?.tagged(workload).length ?? 0
      )
      .toBe(1)

    const taggedServer = await serverForRealScan(launcherPid)
    expect(
      await stopUnopenedKeptCodexChat(taggedServer, {
        sessionId: 'kept-tagged',
        workload,
        rootThreadIds: ['root']
      })
    ).toBe(false)
    expect(taggedServer.keep.endedChats.has('kept-tagged')).toBe(false)
    expect(taggedServer.leases.size).toBe(0)

    const survivors = (await scanCodexLeaseProcesses(ENV, launcherPid))?.tagged(workload) ?? []
    for (const pid of survivors) {
      process.kill(pid, 'SIGKILL')
    }
    await expect
      .poll(
        async () => (await scanCodexLeaseProcesses(ENV, launcherPid))?.tagged(workload).length ?? 0
      )
      .toBe(0)
    expect(
      await stopUnopenedKeptCodexChat(taggedServer, {
        sessionId: 'kept-tagged',
        workload,
        rootThreadIds: ['root']
      })
    ).toBe(true)
    expect(taggedServer.keep.endedChats.has('kept-tagged')).toBe(true)

    // Unbounded: server process not under the orca-provider-exec launcher.
    const plain = spawn('/bin/sleep', ['30'], { stdio: 'ignore', detached: true })
    groups.push(plain.pid!)
    const unboundedServer = await serverForRealScan(plain.pid!)
    expect(
      await stopUnopenedKeptCodexChat(unboundedServer, {
        sessionId: 'kept-unbounded',
        workload: 'w-unbounded',
        rootThreadIds: ['root']
      })
    ).toBe(false)
    expect(unboundedServer.keep.endedChats.has('kept-unbounded')).toBe(false)

    // Unreadable: untagged sibling directly under the launcher outside serverPid's subtree.
    const { dir: orphanDir } = await fakeLauncher(
      '/bin/sleep 30 & echo $! > "$SCAN_DIR/server.pid"; /bin/sleep 30 & wait'
    )
    let serverPid = 0
    await expect
      .poll(async () => {
        const raw = await readFile(join(orphanDir, 'server.pid'), 'utf-8').catch(() => '')
        serverPid = Number(raw.trim())
        return Number.isSafeInteger(serverPid) && serverPid > 0
      })
      .toBe(true)
    await expect
      .poll(async () => (await scanCodexLeaseProcesses(ENV, serverPid))?.unreadable.length ?? 0)
      .toBeGreaterThanOrEqual(1)
    const orphanServer = await serverForRealScan(serverPid)
    expect(
      await stopUnopenedKeptCodexChat(orphanServer, {
        sessionId: 'kept-orphan',
        workload: 'w-orphan',
        rootThreadIds: ['root']
      })
    ).toBe(false)
    expect(orphanServer.keep.endedChats.has('kept-orphan')).toBe(false)
  })
})
