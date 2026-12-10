import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  SharedBotHostsState,
  SharedBotHostView
} from '../../../../../shared/bots/shared-bot-hosts'
import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { endSharedBotPendingOpen, rememberSharedBotOpen } from '@/lib/shared-bot-pending-open'
import { sharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store/index'
import {
  PLUGIN_PANEL_SHOW_WAIT_MS,
  pluginPanelNotShownReason,
  waitForPluginPanelShown
} from './plugin-view-shown'

const P1 = pluginPanelTabKey('local.sample', 'panel-one')

function makePendingCreation(creationId: string): PendingWorktreeCreation {
  return {
    creationId,
    phase: 'creating',
    status: 'creating',
    startedAt: 1,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'repo-1',
      name: 'wt-new',
      setupDecision: 'inherit',
      agent: null,
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
  }
}

describe('pluginPanelNotShownReason', () => {
  // V-10
  it('treats the panel as not shown when stored tab matches but effective tab is another tab', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'folder:group-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: 'bot-activity'
        },
        P1
      )
    ).toBe('the right sidebar shows another tab')
  })

  // V-11
  it('treats the panel as shown when effective tab matches even if stored tab is another tab', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'folder:group-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'bot-activity',
          rightSidebarEffectiveTab: P1
        },
        P1
      )
    ).toBeNull()
  })

  // V-12
  it('falls back to stored rightSidebarTab when rightSidebarEffectiveTab is null or undefined', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: null
        },
        P1
      )
    ).toBeNull()

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: undefined
        },
        P1
      )
    ).toBeNull()

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarEffectiveTab: null
        },
        P1
      )
    ).toBe('the right sidebar shows another tab')
  })
})

describe('content-visibility blockers', () => {
  const initialAppState = useAppStore.getInitialState()
  let uninstallSharedHosts: (() => void) | null = null

  function installPendingSharedBots(...specs: { envId: string; botId: string }[]) {
    const views: SharedBotHostView[] = specs.map((spec, index) => ({
      environmentId: spec.envId,
      shareId: `share-${index + 1}`,
      botId: spec.botId,
      botName: `Shared Agent ${index + 1}`,
      ownerName: 'Owner',
      link: 'unpaired',
      accepting: true,
      placedAt: index + 1,
      agentCard: { mascot: 'H1' },
      holds: false,
      held: []
    }))
    let publishHosts: (state: SharedBotHostsState) => void = () => {}
    vi.stubGlobal('window', {
      api: {
        sharedBotHosts: {
          list: async () => ({ hosts: views, sharing: true, requests: [] }),
          onChanged: (listener: typeof publishHosts) => {
            publishHosts = listener
            return () => {}
          }
        }
      }
    })
    uninstallSharedHosts = installSharedBotHostCatalog()
    publishHosts({ hosts: views, sharing: true, requests: [] })
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        ...specs.map((spec) => ({
          hostId: toRuntimeExecutionHostId(spec.envId),
          state: 'connecting' as const
        }))
      ],
      updateNeeded: []
    })
    return views.map((view) => {
      const placeholder = sharedBotPlaceholder(view)
      expect(placeholder).toBeDefined()
      return stampBotHost(toRuntimeExecutionHostId(view.environmentId), placeholder!)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    endSharedBotPendingOpen()
    uninstallSharedHosts?.()
    uninstallSharedHosts = null
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    vi.unstubAllGlobals()
    vi.useRealTimers()
    useAppStore.setState(initialAppState, true)
  })

  it('treats worktree creation surface as hiding plugin panels and waits until it clears or times out', async () => {
    const creation = makePendingCreation('create-1')
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: P1,
      rightSidebarEffectiveTab: P1,
      activePendingCreationId: creation.creationId,
      pendingWorktreeCreations: { [creation.creationId]: creation }
    })

    expect(pluginPanelNotShownReason(useAppStore.getState(), P1)).toBe(
      'a workspace is still being created'
    )

    let settled = false
    const clearsWait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    }).then((shown) => {
      settled = true
      return shown
    })

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS - 1)
    expect(settled).toBe(false)

    useAppStore.setState({ activePendingCreationId: null })
    expect(await clearsWait).toBe(true)

    useAppStore.setState({ activePendingCreationId: creation.creationId })
    const timeoutWait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    })

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    expect(await timeoutWait).toBe(false)
  })

  it('treats pending shared-bot open as hiding plugin panels and wakes when it clears or times out', async () => {
    const [pendingBot] = installPendingSharedBots({ envId: 'shared-env', botId: 'bot-1' })
    expect(rememberSharedBotOpen(pendingBot, async () => true)).toBe(true)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: P1,
      rightSidebarEffectiveTab: P1
    })

    expect(pluginPanelNotShownReason(useAppStore.getState(), P1)).toBe(
      'a shared agent is still connecting'
    )

    let settled = false
    const clearsWait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    }).then((shown) => {
      settled = true
      return shown
    })

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS - 1)
    expect(settled).toBe(false)

    endSharedBotPendingOpen()
    expect(await clearsWait).toBe(true)

    expect(rememberSharedBotOpen(pendingBot, async () => true)).toBe(true)
    const timeoutWait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    })

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    expect(await timeoutWait).toBe(false)
  })

  it('resolves false when pending shared-bot clear is followed synchronously by switching rightSidebarTab', async () => {
    const [pendingBot] = installPendingSharedBots({ envId: 'shared-env', botId: 'bot-1' })
    expect(rememberSharedBotOpen(pendingBot, async () => true)).toBe(true)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: P1,
      rightSidebarEffectiveTab: P1
    })

    const wait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    })

    endSharedBotPendingOpen()
    useAppStore.getState().setRightSidebarTab('explorer')

    expect(await wait).toBe(false)
  })

  it('stays pending when pending shared-bot clear is followed synchronously by a replacement pending open', async () => {
    const [botA, botB] = installPendingSharedBots(
      { envId: 'shared-env-a', botId: 'bot-a' },
      { envId: 'shared-env-b', botId: 'bot-b' }
    )
    expect(rememberSharedBotOpen(botA, async () => true)).toBe(true)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: P1,
      rightSidebarEffectiveTab: P1
    })

    let settled = false
    const wait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    }).then((shown) => {
      settled = true
      return shown
    })

    expect(rememberSharedBotOpen(botB, async () => true)).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(PLUGIN_PANEL_SHOW_WAIT_MS)
    expect(await wait).toBe(false)
  })

  it('resolves false when pending shared-bot clear is followed synchronously by switching activeWorktreeId', async () => {
    const [pendingBot] = installPendingSharedBots({ envId: 'shared-env', botId: 'bot-1' })
    expect(rememberSharedBotOpen(pendingBot, async () => true)).toBe(true)

    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: 'wt-1',
      rightSidebarOpen: true,
      rightSidebarTab: P1,
      rightSidebarEffectiveTab: P1
    })

    const wait = waitForPluginPanelShown({
      store: useAppStore,
      tabKey: P1,
      initialWorktreeId: 'wt-1',
      isSuperseded: () => false
    })

    endSharedBotPendingOpen()
    useAppStore.setState({ activeWorktreeId: 'wt-2' })

    expect(await wait).toBe(false)
  })
})
