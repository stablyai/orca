import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RustPtyHandle } from '../../pty/rust-pty-host/rust-pty-handle'
import { createDaemonPtySubprocessHandle } from '../pty-subprocess/subprocess-handle'
import { Session } from '../sessions/session'
import {
  releaseShellLifecycleStateFile,
  withShellLifecycleStateFile
} from '../../managed-shell-lifecycle-state-file'
import {
  exportTerminalHostHandover,
  importTerminalHostHandover,
  abortTerminalHostHandover,
  detachTerminalHostSessionsForHandover,
  type TerminalHostHandoverAccess
} from './terminal-host-handover'

const controllers: { current: unknown; receiver: unknown; adopted: boolean } = vi.hoisted(() => ({
  current: undefined,
  receiver: undefined,
  adopted: false
}))
vi.mock('../../pty/rust-pty-host/pty-backend', () => ({
  getActiveRustPtyHostClient: () => controllers.current,
  adoptSharedRustPtyHostClient: async () => {
    controllers.adopted = true
    return controllers.receiver
  }
}))

async function fixture(bound = true) {
  const home = await mkdtemp(join(tmpdir(), 'orca-handover-lifecycle-'))
  const endpoint = {
    socketPath: join(home, 'rust.sock'),
    tokenPath: join(home, 'rust.token'),
    pidPath: join(home, 'rust.pid')
  }
  const transport = {
    isClosed: () => false,
    writePty() {},
    fencedWritePty() {},
    sendControl() {},
    callControl: async () => ({}),
    unregisterHandle() {}
  }
  const makePty = () =>
    new RustPtyHandle({
      handleId: 1,
      pid: 2147483000,
      cols: 80,
      rows: 24,
      shellPath: '/bin/bash',
      transport
    })
  const oldPty = makePty(),
    newPty = makePty()
  const binding = 'handover-lifecycle-fixture'
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    ...(bound ? { _ORCA_SHELL_LIFECYCLE_BINDING: binding } : {})
  }
  const handle = await withShellLifecycleStateFile(env, async () =>
    createDaemonPtySubprocessHandle({
      process: oldPty,
      shellPath: '/bin/bash',
      spawnCwd: home,
      env,
      startupCommandDeliveredInShellArgs: false,
      reportsChildExitStatus: true,
      sessionId: 'handover-fixture',
      startupAgentRecognition: null
    })
  )
  const oldSession = new Session({
    sessionId: 'handover-fixture',
    cols: 80,
    rows: 24,
    subprocess: handle,
    shellReadySupported: false
  })
  const access = (): TerminalHostHandoverAccess => ({
    sessions: new Map(),
    pendingCreations: new Map(),
    getKilledTombstoneIds: () => [],
    addKilledTombstone() {},
    onAdoptedSessionExit() {}
  })
  const oldAccess = access(),
    newAccess = access()
  oldAccess.sessions.set(oldSession.sessionId, oldSession)
  const receiver = {
    initialSessions: [{ ptyId: 1, pid: oldPty.pid }],
    initialExitedSessions: [],
    adoptPty: () => newPty,
    resumeStream: async (_timeout?: number, _onGap?: (ptyId: number) => void) => {}
  }
  controllers.current = {
    isDetachedHost: true,
    isClosed: false,
    endpoint,
    prepareHandover: async () => {},
    abortHandover: async () => {}
  }
  controllers.receiver = receiver
  controllers.adopted = false
  const path = handle.shellLifecycleStatePath
  const frame = (sequence: number) =>
    `\x1b]777;orca-shell-lifecycle;${binding};${sequence};prompt\x07`
  return {
    home,
    binding,
    path,
    frame,
    oldPty,
    newPty,
    oldSession,
    oldAccess,
    newAccess,
    receiver,
    async export() {
      const result = await exportTerminalHostHandover(oldAccess, home)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return result.bundlePath
    },
    async import(bundlePath: string) {
      return importTerminalHostHandover(newAccess, {
        bundlePath,
        rustHostEndpoint: endpoint,
        expectedBundleDir: home
      })
    },
    async dispose() {
      try {
        await abortTerminalHostHandover(oldAccess)
        oldPty.handleExit(0)
        newPty.handleExit(0)
        oldSession.dispose()
        for (const session of newAccess.sessions.values()) {
          session.dispose()
        }
      } finally {
        await releaseShellLifecycleStateFile(path)
        await rm(home, { recursive: true, force: true })
      }
    }
  }
}

describe.skipIf(process.platform === 'win32')('private lifecycle handover', () => {
  it.each([false, true])('keeps visible output after split framing (gap=%s)', async (gap) => {
    const f = await fixture()
    try {
      let oldOutput = '',
        newOutput = ''
      f.oldSession.attachClient({
        onData(data) {
          oldOutput += data
        },
        onExit() {}
      })
      await writeFile(f.path!, `${f.binding};1;prompt\n`)
      f.oldPty.handleData(f.oldPty.pid, Buffer.from(`${f.frame(1)}OLD_VISIBLE`))
      await vi.waitFor(() => expect(oldOutput).toContain('OLD_VISIBLE'))
      expect(oldOutput).not.toContain(f.binding)
      const next = f.frame(2)
      f.oldPty.handleData(f.oldPty.pid, Buffer.from(next.slice(0, 35)))
      const bundle = await f.export()
      const version = JSON.parse(await readFile(bundle, 'utf8')).version
      if (gap) {
        f.receiver.resumeStream = async (_timeout, onGap) => {
          onGap?.(1)
        }
      }
      await f.import(bundle)
      const adopted = f.newAccess.sessions.get(f.oldSession.sessionId)!
      adopted.attachClient({
        onData(data) {
          newOutput += data
        },
        onExit() {}
      })
      expect(await adopted.shellLifecycle.observe('no-children')).toMatchObject({
        phase: 'unknown'
      })
      detachTerminalHostSessionsForHandover(f.oldAccess)
      await writeFile(f.path!, `${f.binding};2;prompt\n`)
      f.newPty.handleData(
        f.newPty.pid,
        Buffer.from(gap ? 'NEW_VISIBLE' : `${next.slice(35)}NEW_VISIBLE`)
      )
      await vi.waitFor(() => expect(newOutput).toContain('NEW_VISIBLE'))
      expect(newOutput).toBe('NEW_VISIBLE')
      expect(newOutput).not.toContain(f.binding)
      expect(newOutput).not.toContain('orca-shell-lifecycle;')
      expect(await adopted.shellLifecycle.observe('no-children')).toMatchObject({
        phase: gap ? 'unknown' : 'prompt'
      })
      expect(version).toBe(2)
    } finally {
      await f.dispose()
    }
  })

  it('lets the receiver release the validated state lease on physical exit', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      await f.import(bundle)
      detachTerminalHostSessionsForHandover(f.oldAccess)
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      expect(existsSync(f.path!)).toBe(true)
      const adopted = f.newAccess.sessions.get(f.oldSession.sessionId)!
      f.newPty.handleExit(0)
      await adopted.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('defers an old-owner release until abort even when the session leaves the map', async () => {
    const f = await fixture()
    try {
      await f.export()
      await releaseShellLifecycleStateFile(f.path)
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      f.oldAccess.sessions.clear()
      await abortTerminalHostHandover(f.oldAccess)
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('retains the live lease after abort and releases it at later physical exit', async () => {
    const f = await fixture()
    try {
      await f.export()
      await abortTerminalHostHandover(f.oldAccess)
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('restores old cleanup ownership when writing the bundle fails', async () => {
    const f = await fixture()
    try {
      const notDirectory = join(f.home, 'not-a-directory')
      await writeFile(notDirectory, 'fixture')
      await expect(exportTerminalHostHandover(f.oldAccess, notDirectory)).rejects.toMatchObject({
        code: 'ENOTDIR'
      })
      expect(existsSync(f.path!)).toBe(true)
      f.oldPty.handleExit(0)
      await f.oldSession.physicalCompletion
      await vi.waitFor(() => expect(existsSync(dirname(f.path!))).toBe(false))
    } finally {
      await f.dispose()
    }
  })

  it('releases a transferred lease when the Rust session was already reaped', async () => {
    const f = await fixture()
    try {
      const bundle = await f.export()
      f.receiver.initialSessions.length = 0
      expect(await f.import(bundle)).toEqual({ importedCount: 0 })
      detachTerminalHostSessionsForHandover(f.oldAccess)
      expect(existsSync(dirname(f.path!))).toBe(false)
    } finally {
      await f.dispose()
    }
  })

  it('rejects a changed lease identity before adopting the Rust controller', async () => {
    const f = await fixture()
    try {
      const bundlePath = await f.export()
      const bundle = JSON.parse(await readFile(bundlePath, 'utf8'))
      const file = await lstat(f.path!, { bigint: true }),
        dir = await lstat(dirname(f.path!), { bigint: true })
      bundle.version = 2
      bundle.sessions[0].shellLifecycle = {
        filter: { binding: f.binding, tail: '', dropping: false, sequence: 0 },
        lease: {
          path: f.path,
          dev: String(file.dev),
          ino: String(file.ino + 1n),
          dirDev: String(dir.dev),
          dirIno: String(dir.ino)
        }
      }
      await writeFile(bundlePath, JSON.stringify(bundle))
      await expect(f.import(bundlePath)).rejects.toThrow('Invalid shell lifecycle lease')
      expect(controllers.adopted).toBe(false)
    } finally {
      await f.dispose()
    }
  })

  it('still imports a version1 unbound session and preserves its output', async () => {
    const f = await fixture(false)
    try {
      const bundle = await f.export()
      expect(JSON.parse(await readFile(bundle, 'utf8')).version).toBe(1)
      expect(await f.import(bundle)).toEqual({ importedCount: 1 })
      let output = ''
      f.newAccess.sessions.get(f.oldSession.sessionId)!.attachClient({
        onData(data) {
          output += data
        },
        onExit() {}
      })
      f.newPty.handleData(f.newPty.pid, Buffer.from('LEGACY_VISIBLE'))
      await vi.waitFor(() => expect(output).toContain('LEGACY_VISIBLE'))
    } finally {
      await f.dispose()
    }
  })
})
