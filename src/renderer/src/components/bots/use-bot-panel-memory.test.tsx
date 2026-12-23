// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields,
  persistedUIWriteFieldsToWireUpdate
} from '@/store/slices/ui/persisted-ui-write-baseline'
import { makePersistedUI } from '@/store/slices/ui/ui-slice-test-harness'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { selectRightSidebarOwnerWorktreeId } from '@/lib/workspace/creation/worktree-creation-surface'
import { useBotPanelMemory } from './use-bot-panel-memory'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const BOT_HOME = folderWorkspaceKey('bot-home')
const OTHER_BOT = folderWorkspaceKey('other-home')

const freshState = useAppStore.getState()

/** Starts the app on `workspaceId` from `persisted`, the way a launch hydrates the profile. */
function launch(persisted: PersistedUIState, workspaceId: string): void {
  useAppStore.setState(freshState, true)
  useAppStore.getState().hydratePersistedUI(persisted, 'startup')
  useAppStore.setState({ activeWorktreeId: workspaceId })
  renderHook(() => useBotPanelMemory())
}

function navigate(workspaceId: string): void {
  act(() => useAppStore.setState({ activeWorktreeId: workspaceId }))
}

/** Shows the creation surface over the active workspace, as starting a new workspace does. */
function startCreation(): void {
  act(() =>
    useAppStore.setState({
      activeView: 'terminal',
      pendingWorktreeCreations: { c1: makeVisiblePendingWorktreeCreation('c1') },
      activePendingCreationId: 'c1'
    })
  )
}

/** What the persisted-UI writer would save now. */
function pendingWrite(): Partial<PersistedUIState> {
  const state = useAppStore.getState()
  if (!state.persistedUIWriteBaseline) {
    throw new Error('UI not hydrated')
  }
  return persistedUIWriteFieldsToWireUpdate(
    diffPersistedUIWriteFields(
      capturePersistedUIWriteBaseline(state),
      state.persistedUIWriteBaseline
    )
  )
}

describe('useBotPanelMemory', () => {
  beforeEach(() => {
    window.localStorage.clear()
    publishBots([
      makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home' }),
      makeTestBot({ id: 'bot-2', folderWorkspaceId: 'other-home' })
    ])
    vi.stubGlobal('api', { ui: { set: async () => {} } })
  })
  afterEach(() => {
    cleanup()
    publishBots([])
    vi.unstubAllGlobals()
  })

  it.each([
    { initial: false, chosen: true },
    { initial: true, chosen: false }
  ])(
    'keeps the workspace toggle to $chosen when a bot plugin writes before render',
    ({ initial, chosen }) => {
      const persisted = makePersistedUI({
        rightSidebarOpen: initial,
        rightSidebarTab: 'source-control'
      })
      // The bot's own preference also opposes the plugin write.
      if (initial) {
        launch(persisted, BOT_HOME)
        act(() => useAppStore.getState().toggleRightSidebar())
        cleanup()
      }

      for (const batched of [false, true]) {
        launch(persisted, 'ws')
        const { toggleRightSidebar, setRightSidebarOpenFromPlugin } = useAppStore.getState()
        if (!batched) {
          act(() => toggleRightSidebar())
        }
        act(() => {
          if (batched) {
            toggleRightSidebar()
          }
          useAppStore.setState({ activeWorktreeId: BOT_HOME })
          expect(setRightSidebarOpenFromPlugin(initial)).toBe(true)
          if (batched) {
            expect(pendingWrite()).toEqual({ rightSidebarOpen: chosen })
          }
        })
        expect(useAppStore.getState().rightSidebarOpen).toBe(initial)
        act(() => useAppStore.getState().setRightSidebarTab('bot-connectors'))
        const write = pendingWrite()
        expect(write).toEqual({ rightSidebarOpen: chosen })
        navigate('ws')
        expect(useAppStore.getState().rightSidebarOpen).toBe(chosen)
        expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
        expect(pendingWrite()).toEqual(write)

        cleanup()
        launch({ ...persisted, ...write }, BOT_HOME)
        expect(useAppStore.getState().rightSidebarOpen).toBe(chosen)
        navigate('ws')
        expect(useAppStore.getState().rightSidebarOpen).toBe(chosen)
        expect(pendingWrite()).toEqual({})
        cleanup()
      }
    }
  )

  it('keeps the workspace close when the bot reveals a tab before a plugin closes it', () => {
    launch(makePersistedUI({ rightSidebarOpen: true, rightSidebarTab: 'checks' }), 'ws')
    act(() => {
      const state = useAppStore.getState()
      state.toggleRightSidebar()
      useAppStore.setState({ activeWorktreeId: BOT_HOME })
      state.setRightSidebarTab('bot-activity')
      state.setRightSidebarOpen(true)
      expect(state.setRightSidebarOpenFromPlugin(false)).toBe(true)
    })
    expect(pendingWrite()).toEqual({ rightSidebarOpen: false })
    navigate('ws')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(useAppStore.getState().rightSidebarTab).toBe('checks')
  })

  it('remembers a manual close after a plugin opens the same bot in the same batch', () => {
    launch(makePersistedUI({ rightSidebarOpen: false }), 'ws')
    navigate(BOT_HOME)
    const { setRightSidebarOpenFromPlugin, toggleRightSidebar } = useAppStore.getState()
    act(() => {
      setRightSidebarOpenFromPlugin(false)
    })
    act(() => {
      setRightSidebarOpenFromPlugin(true)
      toggleRightSidebar()
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    navigate(OTHER_BOT)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  })

  it('keeps the manual choice when a plugin opens immediately afterwards', () => {
    launch(makePersistedUI({ rightSidebarOpen: true }), BOT_HOME)
    const { setRightSidebarOpenFromPlugin, toggleRightSidebar } = useAppStore.getState()
    act(() => {
      toggleRightSidebar()
      setRightSidebarOpenFromPlugin(true)
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    navigate('ws')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  })

  it('attributes each toggle to the bot selected at the time of the action', () => {
    launch(makePersistedUI({ rightSidebarOpen: true }), BOT_HOME)
    act(() => {
      useAppStore.getState().toggleRightSidebar()
      useAppStore.setState({ activeWorktreeId: OTHER_BOT })
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    act(() => {
      useAppStore.setState({ activeWorktreeId: BOT_HOME })
      useAppStore.getState().setRightSidebarOpenFromPlugin(false)
      useAppStore.getState().toggleRightSidebar()
    })
    navigate(OTHER_BOT)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
  })

  it('restores a closed workspace and its tab after a bot-only write or a no-op', () => {
    launch(makePersistedUI({ rightSidebarOpen: false, rightSidebarTab: 'source-control' }), 'ws')
    for (const change of [true, false]) {
      navigate(BOT_HOME)
      act(() => useAppStore.getState().setRightSidebarTab('bot-connectors'))
      const { setRightSidebarOpenFromPlugin } = useAppStore.getState()
      if (change) {
        act(() => {
          setRightSidebarOpenFromPlugin(false)
        })
      }
      act(() => {
        expect(setRightSidebarOpenFromPlugin(true)).toBe(change)
        useAppStore.setState({ activeWorktreeId: 'ws' })
        expect(setRightSidebarOpenFromPlugin(true)).toBe(false)
      })
      expect(useAppStore.getState().rightSidebarOpen).toBe(false)
      expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    }
  })

  it('applies a change on the destination without routing away from the remembered tab', () => {
    launch(makePersistedUI({ rightSidebarOpen: false, rightSidebarTab: 'source-control' }), 'ws')
    navigate(BOT_HOME)
    act(() => useAppStore.getState().setRightSidebarTab('bot-connectors'))
    act(() => {
      useAppStore.getState().toggleRightSidebar()
      useAppStore.setState({ activeWorktreeId: 'ws' })
      expect(useAppStore.getState().setRightSidebarOpenFromPlugin(true)).toBe(true)
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  })

  it('keeps plugin visibility changes out of bot preferences and workspace tab routing', () => {
    launch(makePersistedUI({ rightSidebarOpen: true, rightSidebarTab: 'source-control' }), 'ws')
    navigate(BOT_HOME)
    const { setRightSidebarOpenFromPlugin, toggleRightSidebar } = useAppStore.getState()
    act(() => {
      expect(setRightSidebarOpenFromPlugin(false)).toBe(true)
      expect(setRightSidebarOpenFromPlugin(false)).toBe(false)
    })
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()

    navigate('ws')
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    navigate(BOT_HOME)
    act(() => toggleRightSidebar())
    act(() => {
      setRightSidebarOpenFromPlugin(true)
    })
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBe('["bot-1"]')

    act(() => toggleRightSidebar())
    act(() => useAppStore.getState().setRightSidebarTab('bot-connectors'))
    act(() => {
      setRightSidebarOpenFromPlugin(true)
      useAppStore.setState({ activeWorktreeId: 'ws' })
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
  })

  it('keeps a closed workspace sidebar closed after restarting on a bot page', () => {
    const persisted = makePersistedUI({ rightSidebarOpen: false })
    launch(persisted, 'ws')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(pendingWrite()).toEqual({})

    cleanup()
    launch({ ...persisted, ...pendingWrite() }, BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    navigate('ws')

    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(pendingWrite()).toEqual({})
  })

  it('applies a synced workspace preference on leaving bots without touching the bot panel', () => {
    launch(makePersistedUI({ rightSidebarOpen: true }), 'ws')
    navigate(BOT_HOME)

    act(() =>
      useAppStore
        .getState()
        .hydratePersistedUI(makePersistedUI({ rightSidebarOpen: false }), 'sync')
    )
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()

    navigate('ws')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(pendingWrite()).toEqual({})
  })

  it('restores the workspace sidebar when remounted after leaving a bot page unmounted', () => {
    launch(makePersistedUI({ rightSidebarOpen: false }), 'ws')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)

    cleanup()
    navigate('ws')
    renderHook(() => useBotPanelMemory())

    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(useAppStore.getState().rightSidebarOpenBeforeBots).toBeNull()
    expect(pendingWrite()).toEqual({})
  })
  it('does not auto-open or hijack right sidebar persistence in a popped-out tab window', () => {
    vi.stubGlobal('api', {
      ui: { set: async () => {} },
      ownership: { windowKey: 'tab-bot-1', windowKind: 'tab' }
    })

    launch(makePersistedUI({ rightSidebarOpen: false }), BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(useAppStore.getState().rightSidebarOpenBeforeBots).toBeNull()
    expect(pendingWrite()).toEqual({})

    act(() => useAppStore.getState().toggleRightSidebar())
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(pendingWrite()).toEqual({ rightSidebarOpen: true })
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()
  })

  it('keeps the workspace tab when a bot page tab is picked', () => {
    launch(makePersistedUI({ rightSidebarOpen: true, rightSidebarTab: 'source-control' }), 'ws')
    navigate(BOT_HOME)
    act(() => useAppStore.getState().setRightSidebarTab('bot-connectors'))
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-connectors')
    expect(pendingWrite()).toEqual({})

    navigate('ws')
    expect(useAppStore.getState().rightSidebarTab).toBe('source-control')
    expect(useAppStore.getState().rightSidebarTabBeforeBots).toBeNull()
    expect(pendingWrite()).toEqual({})
  })

  it('lets a sidebar route made with leaving bots win over the workspace tab', () => {
    launch(makePersistedUI({ rightSidebarOpen: true, rightSidebarTab: 'source-control' }), 'ws')
    navigate(BOT_HOME)
    act(() => {
      useAppStore.getState().setRightSidebarTab('checks')
      useAppStore.setState({ activeWorktreeId: 'ws' })
    })
    expect(useAppStore.getState().rightSidebarTab).toBe('checks')
    expect(pendingWrite()).toEqual({ rightSidebarTab: 'checks' })
  })

  it('shows the panel from before bots while a workspace is created from a bot page', () => {
    launch(makePersistedUI({ rightSidebarOpen: false }), 'ws')
    navigate(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)

    startCreation()
    expect(selectRightSidebarOwnerWorktreeId(useAppStore.getState())).toBeNull()
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)

    // Activation hands off in one write (as setActiveWorktree does), so no bot page shows in between.
    act(() => useAppStore.setState({ activeWorktreeId: 'ws', activePendingCreationId: null }))
    expect(selectRightSidebarOwnerWorktreeId(useAppStore.getState())).toBe('ws')
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()
    expect(pendingWrite()).toEqual({})
  })

  it('reopens the bot panel when creation from its page is cancelled', () => {
    launch(makePersistedUI({ rightSidebarOpen: false }), 'ws')
    navigate(BOT_HOME)
    startCreation()
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)

    act(() => useAppStore.getState().setActivePendingWorktreeCreation(null))

    expect(selectRightSidebarOwnerWorktreeId(useAppStore.getState())).toBe(BOT_HOME)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()
    expect(pendingWrite()).toEqual({})
  })
})
