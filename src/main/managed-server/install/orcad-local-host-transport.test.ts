import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forceTerminateProcessTree,
  type forceTerminateProcessTree as ForceTerminate
} from '@orca/process-host/process-tree-termination'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { withOrcadActivationLock } from '../activation/orcad-activation-lock'
import { orcadActivationFenceLockDir } from '../activation/orcad-activation-transaction'
import { isLocalOrcadHostTarget } from './orcad-host-transport'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'

vi.mock('@orca/process-host/process-tree-termination', async (importOriginal) => {
  const api = await importOriginal<{ forceTerminateProcessTree: typeof ForceTerminate }>()
  return { ...api, forceTerminateProcessTree: vi.fn(api.forceTerminateProcessTree) }
})

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('createLocalOrcadHostTransport', () => {
  it('releases an activation fence after the owning transport is cancelled', async () => {
    const remoteHome = await makeTempDir('orca-local-fence-abort-')
    const controller = new AbortController()
    const conn = createLocalOrcadHostTransport({ signal: controller.signal })
    const host = getRemoteHostPlatform('linux-x64')

    await expect(
      withOrcadActivationLock(
        { conn, host, remoteHome },
        async () => {
          controller.abort()
          return 'settled'
        },
        () => 'busy'
      )
    ).resolves.toBe('settled')
    await expect(lstat(orcadActivationFenceLockDir(host, remoteHome))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('executes commands, applies command fences, and copies files with executable modes', async () => {
    const root = await makeTempDir('orca-local-transport-')
    const transport = createLocalOrcadHostTransport({
      target: { kind: 'local', id: 'local-test', label: 'local-test' }
    })
    expect(isLocalOrcadHostTarget(transport.getTarget())).toBe(true)

    const out = await execCommand(transport, 'printf "hello-local"')
    expect(out).toBe('hello-local')

    const fenced = transport.withCommandFence?.('false || exit 77;')
    expect(fenced).toBeDefined()
    await expect(execCommand(fenced!, 'printf "should-not-run"')).rejects.toThrow(
      /failed \(exit 77\)/
    )

    const writtenPath = join(root, 'nested', 'marker.txt')
    await transport.writeFile(writtenPath, 'marker-content')
    expect(await readFile(writtenPath, 'utf8')).toBe('marker-content')

    const srcDir = join(root, 'src-slot')
    const dstDir = join(root, 'dst-slot')
    await mkdir(join(srcDir, 'bin'), { recursive: true })
    await writeFile(join(srcDir, 'bin', 'tool'), '#!/bin/sh\necho ok\n')
    await chmod(join(srcDir, 'bin', 'tool'), 0o755)
    await symlink('bin/tool', join(srcDir, 'tool'))
    await transport.uploadDirectory(srcDir, dstDir, { signal: new AbortController().signal })

    const copiedStat = await stat(join(dstDir, 'bin', 'tool'))
    expect(copiedStat.mode & 0o777).toBe(0o755)
    expect(await readlink(join(dstDir, 'tool'))).toBe('bin/tool')
  })

  it('closes and terminates the spawned local child when transport signal aborts', async () => {
    const controller = new AbortController()
    const transport = createLocalOrcadHostTransport({ signal: controller.signal })
    const channel = await transport.exec('sleep 30')
    let exited = false
    channel.once('exit', () => {
      exited = true
    })
    const errorPromise = new Promise<Error>((resolve) => channel.once('error', resolve))
    controller.abort()
    const error = await errorPromise
    expect(error.name).toBe('AbortError')
    await new Promise<void>((resolve) => {
      if (exited) {
        resolve()
        return
      }
      channel.once('exit', () => resolve())
    })
    expect(exited).toBe(true)
  })

  it('terminates a descendant that ignores TERM and closes its inherited pipes', async () => {
    const root = await makeTempDir('orca-local-group-')
    const transport = createLocalOrcadHostTransport()
    const ready = join(root, 'ready')
    const script = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => {}, 8000)`
    const channel = await transport.exec(
      `${quotePosixShell(process.execPath)} -e ${quotePosixShell(script)} </dev/null >/dev/null 2>&1 & wait`
    )
    const closed = new Promise<void>((resolve) => channel.once('close', () => resolve()))
    const joined = Promise.withResolvers<void>()
    const permitClose = Promise.withResolvers<void>()
    const processTree = await vi.importActual<{ forceTerminateProcessTree: typeof ForceTerminate }>(
      '@orca/process-host/process-tree-termination'
    )
    vi.mocked(forceTerminateProcessTree).mockImplementationOnce(async (child) => {
      const quiet = await processTree.forceTerminateProcessTree(child)
      joined.resolve()
      await permitClose.promise
      return quiet
    })
    let childPid: number
    try {
      childPid = await vi.waitFor(async () => Number(await readFile(ready, 'utf8')))
    } finally {
      channel.close()
      try {
        await Promise.race([
          joined.promise,
          closed.then(() => {
            throw new Error('Channel closed before process-group quiescence')
          })
        ])
      } finally {
        permitClose.resolve()
      }
      await closed
    }
    // A Linux container's init may keep an exited orphan as a zombie.
    await vi.waitFor(async () =>
      expect(await execCommand(transport, `ps -o stat= -p ${childPid} || true`)).toMatch(
        /^\s*(?:Z\S*)?\s*$/
      )
    )
  })

  it('cancels a running command when its per-command execOptions.signal aborts after spawn', async () => {
    const transport = createLocalOrcadHostTransport()
    const commandAbort = new AbortController()
    const channel = await transport.exec('sleep 30', { signal: commandAbort.signal })
    const closed = new Promise<void>((resolve) => {
      channel.once('close', () => resolve())
      channel.once('error', () => resolve())
    })
    commandAbort.abort()
    await expect(closed).resolves.toBeUndefined()
  })
})
