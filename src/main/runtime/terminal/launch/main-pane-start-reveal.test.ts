// A pane main holds is drawn by main's frames: starting its terminal asks the window to reveal
// nothing, so a reveal still in flight cannot remake the tab once the user has closed it.
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

const TAB = 'tab-seeded'
const LEAF = '44444444-4444-4444-8444-444444444444'

describe('a main-held pane’s start', () => {
  it('reveals nothing to the window', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    type SessionWriter = { store: { setWorkspaceSession: (next: unknown) => void } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's store writes the session as main's spawn binding does.
    const { store } = runtime as unknown as SessionWriter
    const reveals: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a start reaches only these notifier calls.
    runtime.setNotifier({
      revealTerminalSession: async (_worktreeId: string, opts: { tabId?: string }) => {
        reveals.push(opts)
        return { tabId: opts.tabId ?? '' }
      }
    } as unknown as RuntimeNotifier)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.setPtyController({
      // As the real spawn does: the pane is bound in main's layout before the terminal registers.
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB]!
        store.setWorkspaceSession({
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: 'pty-started' } }
          }
        })
        return { id: 'pty-started' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })

    const started = await runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })

    expect(started?.id).toBe('pty-started')
    expect(reveals).toEqual([])
  })

  it('clears stale sleeping status when a bound terminal becomes live or startPane runs on a live pane', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-surviving')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    // Simulate a pre-daemon placement pass marking the bound pane sleeping before the surviving PTY connects.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notePaneSleeping is declared on OrcaRuntimeWithFailedStartPanes in the runtime inheritance chain.
    const internals = runtime as unknown as {
      notePaneSleeping: (key: string) => void
    }
    internals.notePaneSleeping(paneKey)
    expect(publishedStatus()).toBe('sleeping')

    // When the surviving PTY registers as connected, stale sleeping status clears immediately.
    runtime.registerPty('pty-surviving', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
    expect(publishedStatus()).toBeUndefined()

    // Even if sleeping status is set while the PTY is already connected, startPane clears it before replying.
    internals.notePaneSleeping(paneKey)
    expect(publishedStatus()).toBe('sleeping')
    const reply = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    })
    expect(reply.ok).toBe(true)
    expect(publishedStatus()).toBeUndefined()
  })

  it('clears starting status when startPane adopts an already-bound live daemon PTY without rebinding', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-surviving')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    // Simulate fast-lane daemon adoption: the live PTY registers without bumping ptyGeneration or running spawnFresh.
    runtime.setPtyController({
      spawn: async () => {
        throw new Error('unexpected fresh spawn during live adoption')
      },
      adoptStablePane: async () => {
        runtime.registerPty('pty-surviving', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
        return {
          result: { id: 'pty-surviving', isReattach: true },
          owner: { handle: 'h-surviving', tabId: TAB, leafId: LEAF, ptyId: 'pty-surviving' },
          materialized: true
        }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notePaneSleeping is declared on OrcaRuntimeWithFailedStartPanes.
    const internals = runtime as unknown as { notePaneSleeping: (key: string) => void }
    internals.notePaneSleeping(paneKey)
    expect(publishedStatus()).toBe('sleeping')

    const reply = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    })
    expect(reply.ok).toBe(true)

    const settled = await runtime.settledPaneForAttach({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    expect(settled.ptyId).toBe('pty-surviving')
    expect(settled.start).toBeNull()
    expect(publishedStatus()).toBeUndefined()
  })

  it('waits for local PTY provider startup before marking bound panes sleeping during placement', async () => {
    let daemonReady = false
    let releaseStartup!: () => void
    const startupReady = new Promise<void>((resolve) => {
      releaseStartup = () => {
        daemonReady = true
        resolve()
      }
    })
    const fixture = await setupMainOwnedWorkspace({
      canRecoverPersistentLocalPtys: () => daemonReady
    })
    const { runtime } = fixture
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-surviving')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    vi.spyOn(runtime, 'getResolvedWorktreeMap').mockResolvedValue(new Map())
    runtime.setPtyController({
      awaitLocalPtyProviderStartup: () => startupReady,
      listProcesses: async () => [
        { id: 'pty-surviving', worktreeId: WORKTREE_ID, cwd: REPO.path, title: 'Shell' }
      ],
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    const placementPromise = runtime.placeUnshownLiveTerminals()
    await Promise.resolve()
    await Promise.resolve()
    // Must not falsely mark bound panes sleeping while daemon provider startup is still in flight.
    expect(publishedStatus()).toBeUndefined()

    releaseStartup()
    await placementPromise
    expect(publishedStatus()).toBeUndefined()
    expect(fixture.ptyRecord('pty-surviving')).toBeDefined()
  })

  it('marks bound panes sleeping when local persistence remains unavailable after provider startup settles', async () => {
    const fixture = await setupMainOwnedWorkspace({
      canRecoverPersistentLocalPtys: () => false
    })
    const { runtime } = fixture
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-gone')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    runtime.setPtyController({
      awaitLocalPtyProviderStartup: async () => {},
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    await runtime.placeUnshownLiveTerminals()
    expect(publishedStatus()).toBe('sleeping')
  })

  it('waits for host-level local PTY provider startup even before ptyController exposes awaitLocalPtyProviderStartup', async () => {
    let daemonReady = false
    let releaseStartup!: () => void
    const startupReady = new Promise<void>((resolve) => {
      releaseStartup = () => {
        daemonReady = true
        resolve()
      }
    })
    const fixture = await setupMainOwnedWorkspace({
      canRecoverPersistentLocalPtys: () => daemonReady,
      awaitLocalPtyProviderStartup: () => startupReady
    })
    const { runtime } = fixture
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-early-rpc')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    vi.spyOn(runtime, 'getResolvedWorktreeMap').mockResolvedValue(new Map())
    runtime.setPtyController({
      listProcesses: async () => [
        { id: 'pty-early-rpc', worktreeId: WORKTREE_ID, cwd: REPO.path, title: 'Shell' }
      ],
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    const placementPromise = runtime.placeUnshownLiveTerminals()
    await Promise.resolve()
    await Promise.resolve()
    expect(publishedStatus()).toBeUndefined()

    releaseStartup()
    await placementPromise
    expect(publishedStatus()).toBeUndefined()
    expect(fixture.ptyRecord('pty-early-rpc')).toBeDefined()
  })

  it('marks resumed sleep record live before settling and refuses to retire a starter-owned PTY', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    type SessionWriter = {
      store: { setWorkspaceSession: (next: unknown) => void }
      resolveMobileSessionResumeCommand: () => unknown
      paneStarter: () => { ownsStart: (key: string, ptyId: string) => boolean }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture exposes internal runtime hooks for regression verification.
    const internals = runtime as unknown as SessionWriter
    const current = fixture.session()
    internals.store.setWorkspaceSession({
      ...current,
      sleepingAgentSessionsByPaneKey: {
        ...current.sleepingAgentSessionsByPaneKey,
        [paneKey]: {
          paneKey,
          tabId: TAB,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'sess-codex-1' },
          prompt: 'resume',
          state: 'done',
          origin: 'worktree-sleep',
          capturedAt: 100,
          updatedAt: 100
        }
      }
    })
    const kill = vi.fn(() => true)
    runtime.setPtyController({
      spawn: async () => {
        const latest = fixture.session()
        const layout = latest.terminalLayoutsByTabId[TAB]!
        internals.store.setWorkspaceSession({
          ...latest,
          terminalLayoutsByTabId: {
            ...latest.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: 'pty-woken' } }
          }
        })
        runtime.registerPty('pty-woken', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
        return { id: 'pty-woken' }
      },
      write: () => true,
      kill,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    vi.spyOn(internals, 'resolveMobileSessionResumeCommand').mockReturnValue({
      command: 'codex resume sess-codex-1',
      launchAgent: 'codex',
      resumeProviderSession: { key: 'session_id', id: 'sess-codex-1' }
    })

    const started = await runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    expect(started?.id).toBe('pty-woken')
    expect(fixture.session().sleepingAgentSessionsByPaneKey?.[paneKey]?.origin).toBe('live')
    expect(internals.paneStarter().ownsStart(paneKey, 'pty-woken')).toBe(true)

    // Even if sleepingAgentSessionsByPaneKey still reports worktree-sleep while lastOutputAt is null,
    // an overlapping second startPane must not retire/kill the PTY that PaneStarter just started.
    const afterResume = fixture.session()
    const resumedRecord = afterResume.sleepingAgentSessionsByPaneKey?.[paneKey]
    expect(resumedRecord).toBeDefined()
    internals.store.setWorkspaceSession({
      ...afterResume,
      sleepingAgentSessionsByPaneKey: {
        ...afterResume.sleepingAgentSessionsByPaneKey,
        [paneKey]: {
          ...resumedRecord!,
          origin: 'worktree-sleep',
          state: 'done'
        }
      }
    })
    const secondReply = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    })
    expect(secondReply.ok).toBe(true)
    expect(kill).not.toHaveBeenCalled()
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe('pty-woken')
  })

  it('invalidates an in-flight start when restartPane stops the pane so a fresh replacement spawns', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-old')
    let releaseFirstSpawn!: () => void
    let spawnCount = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture accesses runtime internals for overlap test.
    const internals = runtime as unknown as {
      store: { setWorkspaceSession: (next: unknown) => void }
      layoutCommandRun: (command: unknown) => { stopBeforeWrite?: (ptyIds: string[]) => boolean }
      paneStarter: () => { ownsStart: (key: string, ptyId: string) => boolean }
    }
    runtime.setPtyController({
      spawn: async () => {
        spawnCount += 1
        const ptyId = spawnCount === 1 ? 'pty-first' : 'pty-replacement'
        if (spawnCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstSpawn = resolve
          })
        }
        const latest = fixture.session()
        const layout = latest.terminalLayoutsByTabId[TAB]!
        internals.store.setWorkspaceSession({
          ...latest,
          terminalLayoutsByTabId: {
            ...latest.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: ptyId } }
          }
        })
        runtime.registerPty(ptyId, WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
        return { id: ptyId }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    const firstStart = runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    await vi.waitFor(() => expect(spawnCount).toBe(1))

    const restartCommand = {
      type: 'restartPane' as const,
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    }
    expect(internals.layoutCommandRun(restartCommand).stopBeforeWrite?.(['pty-old'])).toBe(true)

    const replacement = await runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    releaseFirstSpawn()
    await firstStart

    expect(spawnCount).toBe(2)
    expect(replacement?.id).toBe('pty-replacement')
    expect(internals.paneStarter().ownsStart(paneKey, 'pty-first')).toBe(false)
    expect(internals.paneStarter().ownsStart(paneKey, 'pty-replacement')).toBe(true)
  })

  it('keeps an in-flight start intact when a competing restartPane stop is refused', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-old')
    const publishedStatus = (): string | undefined => {
      const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
      unsubscribe()
      const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
      const tab = ws?.tabs.find((entry) => entry.entityId === TAB)
      return tab?.terminal?.panes.find((pane) => pane.leafId === LEAF)?.status
    }
    let releaseSpawn!: () => void
    let spawnCount = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture accesses runtime internals for refused-stop test.
    const internals = runtime as unknown as {
      store: { setWorkspaceSession: (next: unknown) => void }
      layoutCommandRun: (command: unknown) => { stopBeforeWrite?: (ptyIds: string[]) => boolean }
      paneStarter: () => { ownsStart: (key: string, ptyId: string) => boolean }
    }
    runtime.setPtyController({
      spawn: async () => {
        spawnCount += 1
        await new Promise<void>((resolve) => {
          releaseSpawn = resolve
        })
        const latest = fixture.session()
        const layout = latest.terminalLayoutsByTabId[TAB]!
        internals.store.setWorkspaceSession({
          ...latest,
          terminalLayoutsByTabId: {
            ...latest.terminalLayoutsByTabId,
            [TAB]: { ...layout, ptyIdsByLeafId: { [LEAF]: 'pty-kept' } }
          }
        })
        runtime.registerPty('pty-kept', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
        return { id: 'pty-kept' }
      },
      write: () => true,
      kill: () => false,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    const inFlightStart = runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    await vi.waitFor(() => expect(spawnCount).toBe(1))
    expect(publishedStatus()).toBe('starting')

    const restartCommand = {
      type: 'restartPane' as const,
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    }
    expect(internals.layoutCommandRun(restartCommand).stopBeforeWrite?.(['pty-old'])).toBe(false)

    releaseSpawn()
    const started = await inFlightStart
    expect(started?.id).toBe('pty-kept')
    expect(internals.paneStarter().ownsStart(paneKey, 'pty-kept')).toBe(true)
    expect(publishedStatus()).toBeUndefined()
  })
})
