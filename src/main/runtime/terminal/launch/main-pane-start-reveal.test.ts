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

  it('does not restart a hibernated pane over its in-flight wake start', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const paneKey = `${TAB}:${LEAF}`
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    await runtime.applyLayoutCommand({
      type: 'sleep',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKeys: [paneKey],
      recordOnly: true,
      records: [
        {
          paneKey,
          tabId: TAB,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 's' },
          prompt: 'p',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1,
          origin: 'worktree-sleep',
          restoreOnTabOpenOnly: true
        }
      ]
    })
    fixture.bindPane(TAB, LEAF, 'pty-woken')
    runtime.registerPty('pty-woken', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a restore start marks its pane starting before it spawns.
    const internals = runtime as unknown as {
      showRestoredPaneStart: (key: string, start: 'starting') => void
    }
    internals.showRestoredPaneStart(paneKey, 'starting')

    const reply = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey
    })

    expect(reply.ok).toBe(true)
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe('pty-woken')
  })
})
