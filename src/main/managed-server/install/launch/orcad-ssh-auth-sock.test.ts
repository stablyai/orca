import { execFile, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { promisify } from 'node:util'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_SSH_AUTH_SOCK_MAX_BYTES,
  orcadLaunchSshAuthSockParts,
  orcadPrepareLaunchSshAuthSockCommand,
  orcadRefreshSshAuthSockCommand,
  orcadSshAuthSockFilename,
  parsePreparedLaunchSshAuthSock
} from './orcad-ssh-auth-sock'

const execFileAsync = promisify(execFile)
const LINUX_HOST = getRemoteHostPlatform('linux-x64')

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

function startSshAgent(sockPath: string): { kill: () => void } {
  const out = execFileSync('ssh-agent', ['-s', '-a', sockPath], { encoding: 'utf8' })
  const match = out.match(/SSH_AGENT_PID=(\d+)/)
  if (!match) {
    throw new Error(`Expected SSH_AGENT_PID from ssh-agent: ${out}`)
  }
  const pid = Number(match[1])
  const kill = (): void => {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // Already exited.
    }
    rmSync(sockPath, { force: true })
  }
  cleanups.push(kill)
  return { kill }
}

describe('orcad-ssh-auth-sock (#47388)', () => {
  it('atomically creates and repoints the deterministic private symlink while preserving live agents and target safety', async () => {
    if (process.platform === 'win32') {
      return
    }
    const dir = mkdtempSync('/tmp/oas-')
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const userDataDir = join(dir, 'x'.repeat(50), 'y'.repeat(50), 'orca-data')
    const sock1 = join(dir, 's1.sock')
    const sock2 = join(dir, 's2.sock')
    const sock3 = join(dir, 's3.sock')
    const agent1 = startSshAgent(sock1)
    const agent2 = startSshAgent(sock2)
    startSshAgent(sock3)

    function runPreparedLaunch(ownerId: string, env: NodeJS.ProcessEnv): string {
      const prepareCmd = orcadPrepareLaunchSshAuthSockCommand(LINUX_HOST, userDataDir, {
        ownerId
      })!
      const prepareOut = execFileSync('/bin/sh', ['-c', prepareCmd], { env, encoding: 'utf8' })
      const prepared = parsePreparedLaunchSshAuthSock(prepareOut, userDataDir)
      const parts = orcadLaunchSshAuthSockParts(prepared)
      const snippet = [...parts.sync, ...parts.exportEnv, 'printf "%s" "$SSH_AUTH_SOCK"'].join(' ')
      return execFileSync('/bin/sh', ['-c', snippet], { env, encoding: 'utf8' })
        .trim()
        .split(/\r?\n/u)
        .pop()!
    }

    const launchedSock = runPreparedLaunch('client-a', {
      ...process.env,
      XDG_RUNTIME_DIR: join(dir, 'rt-a'),
      SSH_AUTH_SOCK: sock1
    })
    const activePointer = `/tmp/orca-ssh-${process.getuid?.()}/${orcadSshAuthSockFilename(userDataDir).replace(/\.sock$/, '.active')}`
    cleanups.push(() => {
      rmSync(launchedSock, { force: true })
      rmSync(`${launchedSock}.owner`, { force: true })
      rmSync(`${launchedSock}.gen`, { force: true })
      rmSync(activePointer, { force: true })
    })
    expect(launchedSock).toBe(
      `/tmp/orca-ssh-${process.getuid?.()}/${orcadSshAuthSockFilename(userDataDir)}`
    )
    expect(Buffer.byteLength(launchedSock, 'utf8')).toBeLessThanOrEqual(
      ORCAD_SSH_AUTH_SOCK_MAX_BYTES
    )
    expect(readlinkSync(launchedSock)).toBe(sock1)

    // Same-client relaunch (e.g. orcad upgrade/restart) reuses the exact same symlink so surviving terminals keep healing.
    expect(runPreparedLaunch('client-a', { ...process.env, SSH_AUTH_SOCK: sock1 })).toBe(
      launchedSock
    )

    // Another client must NOT hijack client-a's live agent.
    const refreshClientB = orcadRefreshSshAuthSockCommand(LINUX_HOST, userDataDir, {
      ownerId: 'client-b'
    })!
    execFileSync('/bin/sh', ['-c', refreshClientB], {
      env: { ...process.env, XDG_RUNTIME_DIR: '', SSH_AUTH_SOCK: sock2 }
    })
    expect(readlinkSync(launchedSock)).toBe(sock1)

    // The same client (client-a) overlapping-reconnecting replaces its own live binding immediately.
    const refreshClientA = orcadRefreshSshAuthSockCommand(LINUX_HOST, userDataDir, {
      ownerId: 'client-a'
    })!
    execFileSync('/bin/sh', ['-c', refreshClientA], {
      env: { ...process.env, XDG_RUNTIME_DIR: '', SSH_AUTH_SOCK: sock2 }
    })
    expect(readlinkSync(launchedSock)).toBe(sock2)
    agent1.kill()

    // Once client-a's active agent dies, client-b immediately claims and heals the symlink.
    agent2.kill()
    execFileSync('/bin/sh', ['-c', refreshClientB], {
      env: { ...process.env, XDG_RUNTIME_DIR: '', SSH_AUTH_SOCK: sock3 }
    })
    expect(readlinkSync(launchedSock)).toBe(sock3)

    // A broken socket that accepts and immediately closes (ssh-add exit 1 "communication with agent failed") is replaced.
    const brokenSock = join(dir, 'broken.sock')
    const brokenServer = createServer((socket) => socket.end())
    await new Promise<void>((resolve, reject) => {
      brokenServer.once('error', reject)
      brokenServer.listen(brokenSock, resolve)
    })
    cleanups.push(() => {
      brokenServer.close()
      rmSync(brokenSock, { force: true })
    })
    rmSync(launchedSock, { force: true })
    symlinkSync(brokenSock, launchedSock)
    await execFileAsync('/bin/sh', ['-c', refreshClientA], {
      env: { ...process.env, SSH_AUTH_SOCK: sock3 }
    })
    expect(readlinkSync(launchedSock)).toBe(sock3)

    for (const ignored of ['', join(dir, 'missing.sock'), launchedSock]) {
      execFileSync('/bin/sh', ['-c', refreshClientA], {
        env: { ...process.env, SSH_AUTH_SOCK: ignored }
      })
      expect(readlinkSync(launchedSock)).toBe(sock3)
    }

    // Non-persistent or non-forwarded SSH sessions skip preparation so SSH_AUTH_SOCK stays untouched (unset or host-managed).
    expect(
      orcadPrepareLaunchSshAuthSockCommand(LINUX_HOST, userDataDir, {
        ownerId: 'client-c',
        persistentForwarding: false
      })
    ).toBeNull()

    // Competing cold launch by client-b gets its own isolated absent incarnation path without touching client-a's live link.
    const competingColdSock = runPreparedLaunch('client-b', {
      ...process.env,
      SSH_AUTH_SOCK: ''
    })
    cleanups.push(() => {
      rmSync(competingColdSock, { force: true })
      rmSync(`${competingColdSock}.owner`, { force: true })
      rmSync(`${competingColdSock}.gen`, { force: true })
    })
    expect(competingColdSock).not.toBe(launchedSock)
    expect(existsSync(competingColdSock)).toBe(false)
    expect(() => lstatSync(competingColdSock)).toThrow()
    expect(readlinkSync(launchedSock)).toBe(sock3)

    // When client-b later reconnects with forwarding enabled, a fresh refresh heals client-b's active incarnation.
    const refreshClientB2 = orcadRefreshSshAuthSockCommand(LINUX_HOST, userDataDir, {
      ownerId: 'client-b'
    })!
    execFileSync('/bin/sh', ['-c', refreshClientB2], {
      env: { ...process.env, SSH_AUTH_SOCK: sock3 }
    })
    expect(readlinkSync(competingColdSock)).toBe(sock3)

    // A symlink pointing to a directory at the refresh destination is rejected instead of moving a temp link inside it.
    const dirDestUd = join(dir, 'dir-dest-ud')
    const dirDestLink = `/tmp/orca-ssh-${process.getuid?.()}/${orcadSshAuthSockFilename(dirDestUd)}`
    const targetDir = join(dir, 'target-dir')
    mkdirSync(targetDir, { recursive: true })
    symlinkSync(targetDir, dirDestLink)
    cleanups.push(() => rmSync(dirDestLink, { force: true }))
    const dirRefreshCmd = orcadRefreshSshAuthSockCommand(LINUX_HOST, dirDestUd)!
    execFileSync('/bin/sh', ['-c', dirRefreshCmd], {
      env: { ...process.env, SSH_AUTH_SOCK: sock3 }
    })
    expect(readdirSync(targetDir)).toEqual([])

    // Pre-existing regular file at the refresh destination is never overwritten or deleted.
    const fileDestUd = join(dir, 'file-dest-ud')
    const fileDestPath = `/tmp/orca-ssh-${process.getuid?.()}/${orcadSshAuthSockFilename(fileDestUd)}`
    writeFileSync(fileDestPath, 'keep-me')
    cleanups.push(() => rmSync(fileDestPath, { force: true }))
    const fileRefreshCmd = orcadRefreshSshAuthSockCommand(LINUX_HOST, fileDestUd)!
    execFileSync('/bin/sh', ['-c', fileRefreshCmd], {
      env: { ...process.env, SSH_AUTH_SOCK: sock3 }
    })
    expect(readFileSync(fileDestPath, 'utf8')).toBe('keep-me')
  })
})
