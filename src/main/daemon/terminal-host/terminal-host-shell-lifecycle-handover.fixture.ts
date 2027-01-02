import { getActiveRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  type TerminalHostHandoverAccess
} from './terminal-host-handover'

export async function createShellLifecycleHandoverFixture(
  controllers: { current: unknown; receiver: unknown; adopted: boolean },
  bound = true,
  ptyId = 1
) {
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
      handleId: ptyId,
      pid: 2147483000 - ptyId,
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
      sessionId: `handover-fixture-${ptyId}`,
      isAgent: false,
      startupAgentRecognition: null
    })
  )
  const oldSession = new Session({
    sessionId: `handover-fixture-${ptyId}`,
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
    initialSessions: [{ ptyId, pid: oldPty.pid }],
    initialExitedSessions: [],
    adoptPty: (_pty: { ptyId: number }) => newPty,
    resumeStream: async (_timeout?: number, _onGap?: (ptyId: number) => void) => {}
  }
  const sender = {
    isDetachedHost: true,
    isClosed: false,
    endpoint,
    prepareHandover: async () => {},
    abortHandover: async () => {}
  }
  controllers.current = sender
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
    sender,
    receiver,
    async export() {
      const result = await exportTerminalHostHandover(oldAccess, home, false)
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
    abort: () => abortTerminalHostHandover(getActiveRustPtyHostClient(), oldAccess),
    async dispose() {
      try {
        await abortTerminalHostHandover(getActiveRustPtyHostClient(), oldAccess)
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
