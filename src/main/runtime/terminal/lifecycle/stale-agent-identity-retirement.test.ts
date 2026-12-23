import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  LEAF_ID,
  WORKTREE_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { retireLaunch } from '../launch/launch-evidence'
import { readLaunchedAgentForeground, type ExactAgentName } from '../wait/launched-agent-foreground'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const LAUNCH_NOTE = {
  launchToken: 'tok-reattach',
  launchConfig: { agentCommand: 'claude', agentArgs: '', agentEnv: {} }
}

async function closeDbAfterMicrotasks(db: OrchestrationDb): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
  db.close()
}

describe('stale terminal agentIdentity retirement (#20738)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('clears launchAgent on retired-note reattach only when shell foreground is proven', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('shell')
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-retired-shell',
        providerReattachLaunchIdentity: {
          incarnationId: 'inc-retired-shell',
          launchAgent: 'claude'
        },
        reattach: { launchNote: null }
      })
      const shellPty = runtime['ptysById'].get(PTY_ID)!
      await vi.waitFor(() => expect(shellPty.launchAgent).toBeNull())
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)
      expect(runtime['buildPtyTerminalSummary'](shellPty, new Map()).agentIdentity).toBeUndefined()

      // Post-handover reattach: launchNote is null but Claude still holds foreground.
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('agent')
      registerBoundPty(runtime, 'pty-handover-live', WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-handover-live',
        providerReattachLaunchIdentity: {
          incarnationId: 'inc-handover-live',
          launchAgent: 'claude'
        },
        reattach: { launchNote: null }
      })
      const handoverPty = runtime['ptysById'].get('pty-handover-live')!
      await new Promise((resolve) => setImmediate(resolve))
      expect(handoverPty.launchAgent).toBe('claude')
      expect(runtime['buildPtyTerminalSummary'](handoverPty, new Map()).agentIdentity).toBe(
        'claude'
      )
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('clears agent identity on shell foreground after active-note reattach and keeps it when agent holds foreground', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const setLaunchNote = vi.fn()
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        setLaunchNote,
        getForegroundProcess: async () => 'zsh'
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('shell')
      const shellPty = runtime['ptysById'].get(PTY_ID)!
      shellPty.launchCommandAgent = 'claude'
      shellPty.foregroundAgent = 'claude'
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-shell',
        providerReattachLaunchIdentity: { incarnationId: 'inc-shell', launchAgent: 'claude' },
        reattach: { launchNote: LAUNCH_NOTE }
      })
      await vi.waitFor(() => expect(shellPty.launchEvidence?.kind).toBe('gone'))
      expect(setLaunchNote).toHaveBeenCalledWith(PTY_ID, { retire: 'tok-reattach' })
      expect(shellPty.launchAgent).toBeNull()
      expect(shellPty.launchCommandAgent).toBeNull()
      expect(shellPty.foregroundAgent).toBeNull()
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)
      expect(runtime['buildPtyTerminalSummary'](shellPty, new Map()).agentIdentity).toBeUndefined()

      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('agent')
      registerBoundPty(runtime, 'pty-live-agent', WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-agent',
        providerReattachLaunchIdentity: { incarnationId: 'inc-agent', launchAgent: 'claude' },
        reattach: { launchNote: LAUNCH_NOTE }
      })
      const livePty = runtime['ptysById'].get('pty-live-agent')!
      await vi.waitFor(() => expect(livePty.launchEvidence?.kind).toBe('held'))
      expect(livePty.launchAgent).toBe('claude')
      expect(runtime['buildPtyTerminalSummary'](livePty, new Map()).agentIdentity).toBe('claude')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('requires shell proof on repeated reattach of a gone incarnation and ignores older-relay undefined incarnationId', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { incarnationId: 'inc-gone' })
      retireLaunch(pty, 'inc-gone')
      pty.launchCommandAgent = 'codex'
      pty.foregroundAgent = 'opencode'
      // Repeated reattach while agent still holds foreground (e.g. post-handover) keeps launchAgent.
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('agent')
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-gone',
        providerReattachLaunchIdentity: { incarnationId: 'inc-gone', launchAgent: 'claude' },
        reattach: {}
      })
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')

      // Repeated reattach once shell foreground is proven clears launchAgent, launchCommandAgent, and un-refreshed foregroundAgent.
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('shell')
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-gone',
        providerReattachLaunchIdentity: { incarnationId: 'inc-gone', launchAgent: 'claude' },
        reattach: {}
      })
      await vi.waitFor(() => expect(pty.launchAgent).toBeNull())
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBeNull()

      // Older relay with undefined incarnationId must not match { kind: 'gone', incarnationId: null }.
      registerBoundPty(runtime, 'pty-legacy-relay', WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID
      })
      const legacyPty = runtime['ptysById'].get('pty-legacy-relay')!
      retireLaunch(legacyPty, null)
      legacyPty.launchAgent = 'claude'
      legacyPty.launchCommandAgent = 'codex'
      legacyPty.foregroundAgent = 'opencode'
      runtime.registerPty('pty-legacy-relay', WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        reattach: {}
      })
      expect(legacyPty.launchAgent).toBe('claude')
      expect(legacyPty.launchCommandAgent).toBe('codex')
      expect(legacyPty.foregroundAgent).toBe('opencode')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('retires cached identity on observeWorkerAgentExit only when shell foreground is proven and restart does not hold pane', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const setLaunchNote = vi.fn()
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        setLaunchNote,
        getForegroundProcess: async () => 'zsh'
      })
      const pty = runtime['ptysById'].get(PTY_ID)!
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      pty.launchEvidence = {
        kind: 'held',
        incarnationId: pty.incarnationId,
        agent: 'claude',
        token: 'tok-live',
        config: { agentArgs: '', agentEnv: {} }
      }
      const holdsSpy = vi
        .spyOn(runtime['terminalWorkerRestartResume'], 'holdsPane')
        .mockReturnValueOnce(true)
      const fgSpy = vi.spyOn(runtime, 'readLaunchedAgentForeground')
      runtime.observeWorkerAgentExit(PANE_KEY)
      await new Promise((resolve) => setImmediate(resolve))
      expect(fgSpy).not.toHaveBeenCalled()
      expect(pty.launchAgent).toBe('claude')

      // Late exit hook arriving while a replacement agent holds foreground leaves the new launch intact.
      holdsSpy.mockReturnValueOnce(false)
      fgSpy.mockResolvedValueOnce('agent')
      runtime.observeWorkerAgentExit(PANE_KEY)
      await new Promise((resolve) => setImmediate(resolve))
      expect(setLaunchNote).not.toHaveBeenCalled()
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchEvidence?.kind).toBe('held')

      holdsSpy.mockReturnValueOnce(false)
      fgSpy.mockResolvedValueOnce('shell')
      runtime.observeWorkerAgentExit(PANE_KEY)
      await vi.waitFor(() => expect(pty.launchAgent).toBeNull())
      expect(setLaunchNote).toHaveBeenCalledWith(PTY_ID, { retire: 'tok-live' })
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBeNull()
      expect(runtime['buildPtyTerminalSummary'](pty, new Map()).agentIdentity).toBeUndefined()
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('aborts observeWorkerAgentExit retirement if a restart takes the pane hold during the probe', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const setLaunchNote = vi.fn()
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        setLaunchNote,
        getForegroundProcess: async () => 'zsh'
      })
      const pty = runtime['ptysById'].get(PTY_ID)!
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      pty.launchEvidence = {
        kind: 'held',
        incarnationId: pty.incarnationId,
        agent: 'claude',
        token: 'tok-held',
        config: { agentArgs: '', agentEnv: {} }
      }
      let held = false
      vi.spyOn(runtime['terminalWorkerRestartResume'], 'holdsPane').mockImplementation(() => held)
      let resolveFg!: (value: 'shell' | 'agent' | 'unknown') => void
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementationOnce(
        () => new Promise((resolve) => (resolveFg = resolve))
      )
      runtime.observeWorkerAgentExit(PANE_KEY)
      held = true
      resolveFg('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(setLaunchNote).not.toHaveBeenCalled()
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')
      expect(pty.launchEvidence?.kind).toBe('held')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('discards superseded reattach shell probes and preserves newer foreground observations', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { incarnationId: 'inc-race' })
      retireLaunch(pty, 'inc-race')
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      const resolvers: ((value: 'shell' | 'agent' | 'unknown') => void)[] = []
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementation(
        () => new Promise((resolve) => resolvers.push(resolve))
      )

      // Older reattach probe is superseded by a second reattach probe before resolving 'shell'.
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-race',
        providerReattachLaunchIdentity: { incarnationId: 'inc-race', launchAgent: 'claude' },
        reattach: {}
      })
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-race',
        providerReattachLaunchIdentity: { incarnationId: 'inc-race', launchAgent: 'claude' },
        reattach: {}
      })
      expect(resolvers).toHaveLength(2)
      resolvers[0]('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      // Newer foreground observation (even same agent name) during the active shell probe fences all identity fields.
      runtime['recordForegroundAgentObservation'](pty, 'claude')
      resolvers[1]('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      // Once the launch is gone, foreground refresh requires fresh shell confirmation and respects newer observations.
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => 'pwsh.exe'
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      const probeSpy = vi.spyOn(runtime, 'readLaunchedAgentForeground')
      probeSpy.mockResolvedValueOnce('unknown')
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(false)
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      probeSpy.mockImplementationOnce(async (_ptyId, _agent, exact) => {
        if (exact) {
          exact.freshShell = false
        }
        return 'shell'
      })
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(false)
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      let resolveConfirm!: (value: 'shell' | 'agent' | 'unknown') => void
      probeSpy.mockImplementationOnce(() => new Promise((resolve) => (resolveConfirm = resolve)))
      const pendingRefresh = runtime['ptyForegroundAgent'].refresh(PTY_ID)
      await vi.waitFor(() => expect(resolveConfirm).toBeDefined())
      runtime['recordForegroundAgentObservation'](pty, 'claude')
      resolveConfirm('shell')
      await expect(pendingRefresh).resolves.toBe(false)
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      probeSpy.mockResolvedValueOnce('shell')
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(true)
      expect(pty.launchAgent).toBeNull()
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBeNull()
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('requires shell proof before clearing matching foregroundAgent on OSC 133;D marks', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      // Early-return branch: unverified OSC 133;D mark preserves manual foregroundAgent; PTY exit clears it and touches snapshots.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      retireLaunch(pty)
      pty.launchAgent = null
      pty.launchCommandAgent = null
      pty.foregroundAgent = 'codex'
      runtime['retirePtyAgentLaunchAuthority'](PTY_ID, true, false)
      expect(pty.foregroundAgent).toBe('codex')
      expect(touchSpy).not.toHaveBeenCalled()

      runtime['retirePtyAgentLaunchAuthority'](PTY_ID, undefined)
      expect(pty.foregroundAgent).toBeNull()
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)

      // CommandFinishArbiter 'unknown' path clears launch fields but preserves matching foregroundAgent.
      vi.spyOn(runtime, 'launchedAgentHostProvesAgent').mockReturnValue(true)
      vi.spyOn(runtime, 'readCommandMarkForeground').mockResolvedValueOnce('unknown')
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      await vi.waitFor(() => expect(pty.launchAgent).toBeNull())
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBe('claude')

      // CommandFinishArbiter 'shell' path clears matching foregroundAgent (including wrapper identity).
      vi.spyOn(runtime, 'readCommandMarkForeground').mockResolvedValueOnce('shell')
      pty.launchAgent = 'claude-agent-teams'
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      await vi.waitFor(() => expect(pty.foregroundAgent).toBeNull())
      expect(pty.launchAgent).toBeNull()

      // OSC 133;C settling a pending OSC 133;D retires launch metadata without clearing foregroundAgent.
      vi.spyOn(runtime, 'readCommandMarkForeground').mockImplementationOnce(
        () => new Promise(() => {})
      )
      pty.launchAgent = 'claude'
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      runtime['noteCommandStarted'](PTY_ID)
      expect(pty.launchAgent).toBeNull()
      expect(pty.foregroundAgent).toBe('claude')

      // A newer foreground observation during an awaited 'shell' read preserves foregroundAgent.
      let resolveMark!: (value: 'shell' | 'agent' | 'unknown') => void
      vi.spyOn(runtime, 'readCommandMarkForeground').mockImplementationOnce(
        () => new Promise((resolve) => (resolveMark = resolve))
      )
      pty.launchAgent = 'claude'
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      runtime['recordForegroundAgentObservation'](pty, 'claude')
      resolveMark('shell')
      await vi.waitFor(() => expect(pty.launchAgent).toBeNull())
      expect(pty.foregroundAgent).toBe('claude')

      // Unrelated foregroundAgent survives a shell-proven retired launch mark.
      pty.launchAgent = 'claude'
      pty.foregroundAgent = 'codex'
      runtime['retirePtyAgentLaunchAuthority'](PTY_ID, true, true)
      expect(pty.launchAgent).toBeNull()
      expect(pty.foregroundAgent).toBe('codex')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('probes foregroundAgent on repeated gone reattach and respects same-agent controller refresh generation', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => 'claude'
      })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { incarnationId: 'inc-fg-only' })
      retireLaunch(pty, 'inc-fg-only')
      pty.launchAgent = null
      pty.launchCommandAgent = null
      pty.foregroundAgent = 'claude'

      // Repeated gone reattach with only foregroundAgent set probes it and clears on proven shell.
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValueOnce('shell')
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-fg-only',
        reattach: {}
      })
      await vi.waitFor(() => expect(pty.foregroundAgent).toBeNull())

      // Same-agent RuntimePtyForegroundAgent.load() refresh bumps generation and blocks a stale shell probe.
      pty.foregroundAgent = 'claude'
      let resolveFg!: (value: 'shell' | 'agent' | 'unknown') => void
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementationOnce(
        () => new Promise((resolve) => (resolveFg = resolve))
      )
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-fg-only',
        reattach: {}
      })
      await runtime['ptyForegroundAgent'].refresh(PTY_ID)
      resolveFg('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.foregroundAgent).toBe('claude')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('keeps cached SSH fallback reads from clearing foregroundAgent on command finish', async () => {
    const exact: ExactAgentName = { named: false }
    const result = await readLaunchedAgentForeground(
      { getForegroundProcess: async () => 'zsh' },
      { remote: true, windows: false },
      PTY_ID,
      'claude',
      undefined,
      exact
    )
    expect(result).toBe('shell')
    expect(exact.freshShell).toBe(false)

    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => 'zsh'
      })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { connectionId: 'conn-ssh' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubbing protected pathFlavorForPty to select POSIX SSH.
      const host = runtime as unknown as { pathFlavorForPty: () => 'posix' | 'win32' }
      vi.spyOn(host, 'pathFlavorForPty').mockReturnValue('posix')
      pty.launchAgent = 'claude'
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      await vi.waitFor(() => expect(pty.launchAgent).toBeNull())
      expect(pty.foregroundAgent).toBe('claude')

      retireLaunch(pty)
      pty.launchAgent = null
      pty.launchCommandAgent = null
      pty.foregroundAgent = 'claude'
      runtime['noteCommandFinished'](PTY_ID, 0)
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.foregroundAgent).toBe('claude')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('discards worker-exit shell probes superseded by a newer exit or reattach probe', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { incarnationId: 'inc-exit-race' })
      retireLaunch(pty, 'inc-exit-race')
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      vi.spyOn(runtime['terminalWorkerRestartResume'], 'holdsPane').mockReturnValue(false)
      let resolveOldExit!: (value: 'shell' | 'agent' | 'unknown') => void
      let resolveNewExit!: (value: 'shell' | 'agent' | 'unknown') => void
      let resolveRaceExit!: (value: 'shell' | 'agent' | 'unknown') => void
      vi.spyOn(runtime, 'readLaunchedAgentForeground')
        .mockImplementationOnce(() => new Promise((resolve) => (resolveOldExit = resolve)))
        .mockImplementationOnce(() => new Promise((resolve) => (resolveNewExit = resolve)))
        .mockImplementationOnce(() => new Promise((resolve) => (resolveRaceExit = resolve)))
        .mockImplementationOnce(() => new Promise(() => {}))

      runtime.observeWorkerAgentExit(PANE_KEY)
      runtime.observeWorkerAgentExit(PANE_KEY)
      resolveNewExit('agent')
      resolveOldExit('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      runtime.observeWorkerAgentExit(PANE_KEY)
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-exit-race',
        providerReattachLaunchIdentity: { incarnationId: 'inc-exit-race', launchAgent: 'claude' },
        reattach: {}
      })
      resolveRaceExit('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('touches mobile snapshots when command-only launch retirement clears identity', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      pty.launchToken = null
      pty.launchIncarnationId = null
      pty.launchAgent = null
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      pty.launchEvidence = undefined
      runtime['retirePtyAgentLaunchAuthority'](PTY_ID, true, true)
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBeNull()
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })

  it('preserves fresh split command identity, confirms replacement agents on retired launches, and fences reattach against newer exit probes', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
      const pty = runtime['ptysById'].get(PTY_ID)!
      Object.assign(pty, { incarnationId: 'inc-r6' })
      retireLaunch(pty, 'inc-r6')

      // Fresh split with --command (launchAgent null, launchCommandAgent set) is never cleared by retired branch.
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => 'zsh'
      })
      const fgProbeSpy = vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
      pty.launchAgent = null
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = null
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(false)
      expect(pty.launchCommandAgent).toBe('claude')
      expect(fgProbeSpy).not.toHaveBeenCalled()

      // Replacing a retired launchAgent with a different cached agent requires fresh confirmation.
      runtime.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => 'codex'
      })
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      const markSpy = vi
        .spyOn(runtime, 'readCommandMarkForeground')
        .mockResolvedValueOnce('unknown')
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(false)
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on protected touchMobileSessionSnapshotsForPty on OrcaRuntimeService.
      const touchSpy = vi.spyOn(runtime as never, 'touchMobileSessionSnapshotsForPty')
      markSpy.mockResolvedValueOnce('agent')
      await expect(runtime['ptyForegroundAgent'].refresh(PTY_ID)).resolves.toBe(true)
      expect(pty.launchAgent).toBeNull()
      expect(pty.launchCommandAgent).toBeNull()
      expect(pty.foregroundAgent).toBe('codex')
      expect(touchSpy).toHaveBeenCalledWith(PTY_ID)

      // A newer worker-exit probe returning 'agent' invalidates an older reattach 'shell' probe.
      pty.launchAgent = 'claude'
      pty.launchCommandAgent = 'claude'
      pty.foregroundAgent = 'claude'
      vi.spyOn(runtime['terminalWorkerRestartResume'], 'holdsPane').mockReturnValue(false)
      let resolveReattach!: (value: 'shell' | 'agent' | 'unknown') => void
      let resolveExit!: (value: 'shell' | 'agent' | 'unknown') => void
      fgProbeSpy
        .mockImplementationOnce(() => new Promise((resolve) => (resolveReattach = resolve)))
        .mockImplementationOnce(() => new Promise((resolve) => (resolveExit = resolve)))
      runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'inc-r6',
        providerReattachLaunchIdentity: { incarnationId: 'inc-r6', launchAgent: 'claude' },
        reattach: {}
      })
      runtime.observeWorkerAgentExit(PANE_KEY)
      resolveExit('agent')
      resolveReattach('shell')
      await new Promise((resolve) => setImmediate(resolve))
      expect(pty.launchAgent).toBe('claude')
      expect(pty.launchCommandAgent).toBe('claude')
      expect(pty.foregroundAgent).toBe('claude')
    } finally {
      await closeDbAfterMicrotasks(db)
    }
  })
})
