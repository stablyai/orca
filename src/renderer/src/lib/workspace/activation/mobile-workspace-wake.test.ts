import { expect, it, onTestFinished, vi } from 'vitest'
import { takePendingBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store/index'
import { registerHibernatedAgentWakeOwner } from '../../agent-session/resume/hibernated-agent-wake-owners'
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { wakeSleepingAgentsForWorktreeInBackground } from '../../agent-session/resume/wake-sleeping-agents-in-background'
import { gateWorktreeAgentActivation } from './worktree-agent-activation-gate'

const worktreeId = 'repo::/workspace'
const paneKey = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70:1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'

function setupWake(result?: 'repeated' | 'live session' | 'unavailable inventory') {
  const original = useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const firstInventory = Promise.withResolvers<never[]>()
  let localInventoryReads = 0
  const secondStarted = Promise.withResolvers<void>()
  const secondInventory = Promise.withResolvers<never[]>()
  onTestFinished(() => {
    firstInventory.resolve([])
    secondInventory.resolve([])
    vi.unstubAllGlobals()
    takePendingBackgroundTerminalWorktreeMount(worktreeId)
    useAppStore.setState(original)
  })
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'local',
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    sleepingAgentSessionsByPaneKey: {
      [paneKey]: {
        paneKey,
        worktreeId,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'mobile-test' },
        prompt: '',
        state: 'working',
        origin: 'live',
        capturedAt: 100,
        updatedAt: 100
      }
    }
  })
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
    api: {
      worktrees: { retireStrandedSleepRecord: async () => undefined },
      runtime: {
        call: async ({ method }: { method: string }) => {
          if (method === 'layout.apply') {
            return { ok: true, result: { ok: true, result: {} } }
          }
          return { ok: true, result: { worktree: worktreeId, tabs: [] } }
        }
      },
      pty: {
        listSessions: async ({ connectionId }: { connectionId: string | null }) => {
          // The other host must not consume the local wake.
          if (connectionId !== null) {
            throw new Error('remote offline')
          }
          localInventoryReads++
          if (localInventoryReads === 1) {
            started.resolve()
            return firstInventory.promise
          }
          if (result === 'repeated' && localInventoryReads === 2) {
            secondStarted.resolve()
            return secondInventory.promise
          }
          if (result === 'unavailable inventory') {
            throw new Error('offline')
          }
          return result === 'live session' ? [{ id: 'live', worktreeId, exiting: true }] : []
        }
      }
    }
  })

  return {
    started,
    firstInventory,
    secondStarted,
    secondInventory,
    reads: () => localInventoryReads
  }
}

async function switchAway(via: 'ssh:other' | 'runtime:paired' = 'ssh:other') {
  useAppStore.setState({ activeWorkspaceExecutionHostId: via })
  await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('blocked')
}
function returnHome() {
  useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
}
function expectMountedTab() {
  const state = useAppStore.getState()
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  expect(tabs).toHaveLength(1)
  const tabId = tabs[0]!.id
  expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)?.tabIds).toEqual([tabId])
  expect(state.sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
  return tabId
}

it.each(['desktop', 'joined phone'] as const)(
  'keeps the selected chat during %s terminal recovery',
  async (caller) => {
    const { started, firstInventory } = setupWake()
    if (caller === 'joined phone') {
      void wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    }
    const pending = gateWorktreeAgentActivation(worktreeId)
    await started.promise
    const chat = useAppStore.getState().createUnifiedTab(worktreeId, 'agent-session', {
      agentSessionAgent: 'claude',
      executionHostId: 'local'
    })
    firstInventory.resolve([])
    await pending
    const state = useAppStore.getState()
    expect(selectActiveTabForWorktree(state, worktreeId)?.id).toBe(chat.id)
    expectMountedTab()
  }
)

it.each(['ssh:other', 'runtime:paired'] as const)(
  'rechecks inventory after a mobile wake via %s',
  async (via) => {
    const { started, firstInventory, reads } = setupWake()
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    await switchAway(via)
    returnHome()
    firstInventory.resolve([])
    await pending
    expect(reads()).toBe(2)
    expectMountedTab()
  }
)

it.each(['before', 'after'] as const)(
  'preserves a wake when its owner reactivates %s the original reply',
  async (order) => {
    const { started, firstInventory } = setupWake()
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    await switchAway()
    if (order === 'after') {
      firstInventory.resolve([])
      await pending
      expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)).toBeNull()
      expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]).toBeDefined()
    }
    returnHome()
    await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('resumed')
    firstInventory.resolve([])
    await pending
    const tabId = expectMountedTab()
    expect(useAppStore.getState().activeTabId).toBe(tabId)
  }
)

it('recovers once if a second activation also loses its host before the first reply', async () => {
  const { started, firstInventory, secondStarted, secondInventory } = setupWake('repeated')
  const first = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  await switchAway()
  returnHome()
  const second = gateWorktreeAgentActivation(worktreeId)
  await secondStarted.promise
  await switchAway()
  secondInventory.resolve([])
  await second
  returnHome()
  firstInventory.resolve([])
  await first
  expectMountedTab()
})

it.each([true, false])(
  'remembers desktop selection when a phone joins (foreground %s)',
  async (foreground) => {
    const { started, firstInventory } = setupWake()
    useAppStore.setState({ activeTabTypeByWorktree: { [worktreeId]: 'editor' } })
    const desktop = gateWorktreeAgentActivation(worktreeId)
    await started.promise
    wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    if (!foreground) {
      useAppStore.setState({
        activeWorktreeId: 'other::/other',
        worktreesByRepo: {
          repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local' })]
        },
        activeTabId: 'other-tab',
        activeTabType: 'editor'
      })
    }
    firstInventory.resolve([])
    await desktop
    const tabId = expectMountedTab()
    const state = useAppStore.getState()
    expect(state.activeTabId).toBe(foreground ? tabId : 'other-tab')
    expect(state.activeTabTypeByWorktree[worktreeId]).toBe('terminal')
    expect(state.activeTabType).toBe(foreground ? 'terminal' : 'editor')
  }
)

it.each(['desktop', 'phone', 'joined', 'refresh'] as const)(
  'limits phone mounts to the requested conversations during %s recovery',
  async (caller) => {
    const { started, firstInventory } = setupWake()
    const original = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]!
    const secondKey = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70:2298d567-252a-4291-8aa6-0284dd520d69'
    const replaceSecond = (id: string) =>
      useAppStore.setState({
        sleepingAgentSessionsByPaneKey: {
          [paneKey]: original,
          [secondKey]: {
            ...original,
            paneKey: secondKey,
            capturedAt: 200,
            providerSession: { key: 'session_id', id }
          }
        }
      })
    replaceSecond('second')
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    if (caller === 'joined') {
      void gateWorktreeAgentActivation(worktreeId)
    } else {
      await switchAway()
    }
    if (caller === 'desktop') {
      firstInventory.resolve([])
      await pending
    }
    replaceSecond(caller === 'refresh' ? 'second' : 'replacement')
    returnHome()
    if (caller === 'desktop') {
      await gateWorktreeAgentActivation(worktreeId)
    } else {
      firstInventory.resolve([])
      await pending
    }
    const state = useAppStore.getState()
    const tabs = state.tabsByWorktree[worktreeId] ?? []
    expect(tabs).toHaveLength(caller === 'phone' ? 1 : 2)
    expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)?.tabIds).toEqual(
      caller === 'refresh' ? tabs.map((tab) => tab.id) : [tabs[0]!.id]
    )
    expect(state.activeTabId).toBe(caller === 'desktop' || caller === 'joined' ? tabs[1]!.id : null)
    expect(Boolean(state.sleepingAgentSessionsByPaneKey[secondKey])).toBe(caller === 'phone')
  }
)

function placeSleepingTab(sessionId: string) {
  const state = useAppStore.getState()
  const tab = state.createTab(worktreeId, undefined, undefined, {
    activate: false,
    recordInteraction: false
  })
  const placedKey = `${tab.id}:2298d567-252a-4291-8aa6-0284dd520d69`
  const original = state.sleepingAgentSessionsByPaneKey[paneKey]!
  useAppStore.setState({
    sleepingAgentSessionsByPaneKey: {
      [paneKey]: original,
      [placedKey]: {
        ...original,
        paneKey: placedKey,
        tabId: tab.id,
        origin: 'worktree-sleep',
        capturedAt: 200,
        providerSession: { key: 'session_id', id: sessionId }
      }
    }
  })
}

it('mounts the requested conversation once when a newer record wins during inventory', async () => {
  const { started, firstInventory } = setupWake()
  placeSleepingTab('mobile-test')
  const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  // The newer record becomes eligible only after its preserved tab disappears.
  useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] } })
  firstInventory.resolve([])
  await expect(pending).resolves.toBe('resumed')
  const { tabsByWorktree, pendingStartupByTabId } = useAppStore.getState()
  const tabs = tabsByWorktree[worktreeId] ?? []
  expect(tabs).toHaveLength(1)
  const id = tabs[0]!.id
  expect(pendingStartupByTabId[id]?.resumeProviderSession?.id).toBe('mobile-test')
  expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)?.tabIds).toEqual([id])
})

it.each([false, true])(
  'includes a conversation stranded during phone inventory (displaced %s)',
  async (displaced) => {
    const { started, firstInventory } = setupWake()
    placeSleepingTab('placed')
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] } })
    if (displaced) {
      await switchAway()
      returnHome()
    }
    firstInventory.resolve([])
    await pending
    const { pendingStartupByTabId } = useAppStore.getState()
    const mounted = takePendingBackgroundTerminalWorktreeMount(worktreeId)
    const sessions = mounted?.tabIds?.map(
      (id) => pendingStartupByTabId[id]?.resumeProviderSession?.id
    )
    expect(sessions?.sort()).toEqual(['mobile-test', 'placed'])
  }
)

it('retries the surviving phone conversation when the initial session is replaced', async () => {
  const { started, firstInventory } = setupWake()
  placeSleepingTab('placed')
  const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  const records = useAppStore.getState().sleepingAgentSessionsByPaneKey
  useAppStore.setState({
    sleepingAgentSessionsByPaneKey: {
      ...records,
      [paneKey]: { ...records[paneKey]!, providerSession: { key: 'session_id', id: 'replacement' } }
    },
    tabsByWorktree: { [worktreeId]: [] }
  })
  await switchAway()
  returnHome()
  firstInventory.resolve([])
  await expect(pending).resolves.toBe('resumed')
  const { pendingStartupByTabId, sleepingAgentSessionsByPaneKey } = useAppStore.getState()
  const mounted = takePendingBackgroundTerminalWorktreeMount(worktreeId)
  expect(
    mounted?.tabIds?.map((id) => pendingStartupByTabId[id]?.resumeProviderSession?.id)
  ).toEqual(['placed'])
  expect(sleepingAgentSessionsByPaneKey[paneKey]?.providerSession?.id).toBe('replacement')
})

it('keeps the phone mount when desktop takes over an outstanding inventory read', async () => {
  const { started, firstInventory, secondStarted, secondInventory, reads } = setupWake('repeated')
  placeSleepingTab('placed')
  const phone = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  await switchAway()
  useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] } })
  returnHome()
  const desktop = gateWorktreeAgentActivation(worktreeId)
  await secondStarted.promise
  firstInventory.resolve([])
  await phone
  useAppStore.setState({
    activeWorktreeId: 'other::/other',
    worktreesByRepo: {
      repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local' })]
    }
  })
  secondInventory.resolve([])
  await expect(desktop).resolves.toBe('resumed')
  expect(reads()).toBe(2)
  const { pendingStartupByTabId } = useAppStore.getState()
  const mounted = takePendingBackgroundTerminalWorktreeMount(worktreeId)
  expect(
    mounted?.tabIds?.map((id) => pendingStartupByTabId[id]?.resumeProviderSession?.id).sort()
  ).toEqual(['mobile-test', 'placed'])
})

it('recovers a newly stranded tab on desktop without adding it to a blocked phone wake', async () => {
  const { started, firstInventory } = setupWake()
  placeSleepingTab('placed')
  const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  await switchAway()
  firstInventory.resolve([])
  await expect(pending).resolves.toBe('blocked')

  // The preserved tab vanished while away. Only desktop recovery now owns this record.
  useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] } })
  returnHome()
  await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('resumed')
  const { tabsByWorktree, pendingStartupByTabId } = useAppStore.getState()
  const sessionId = (id: string) => pendingStartupByTabId[id]?.resumeProviderSession?.id
  const restored = (tabsByWorktree[worktreeId] ?? []).map((tab) => sessionId(tab.id))
  expect(restored.sort()).toEqual(['mobile-test', 'placed'])
  const mounted = takePendingBackgroundTerminalWorktreeMount(worktreeId)
  expect(mounted?.tabIds?.map(sessionId)).toEqual(['mobile-test'])
})

it('does not attach an abandoned wake to a replacement session in the same pane', async () => {
  const { started, firstInventory } = setupWake()
  const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
  await started.promise
  await switchAway()
  firstInventory.resolve([])
  await pending
  const previous = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]!
  useAppStore.setState({
    sleepingAgentSessionsByPaneKey: {
      [paneKey]: { ...previous, providerSession: { key: 'session_id', id: 'replacement' } }
    }
  })
  returnHome()
  await expect(gateWorktreeAgentActivation(worktreeId)).resolves.toBe('resumed')
  expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)).toBeNull()
  expect(useAppStore.getState().activeTabId).toBeTruthy()
})

it.each([true, false])(
  'rechecks in-place ownership after host return (owner present %s)',
  async (present) => {
    const { started, firstInventory } = setupWake()
    const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]!
    const unregister = registerHibernatedAgentWakeOwner({
      worktreeId,
      tabId: paneKey.split(':')[0]!,
      wake: (detail) => {
        detail.wokenClaimKeys?.add(getProviderSessionClaimKey(record))
      }
    })
    onTestFinished(unregister)
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    await switchAway()
    firstInventory.resolve([])
    await pending
    if (!present) {
      unregister()
    }
    returnHome()
    await gateWorktreeAgentActivation(worktreeId)
    if (!present) {
      expectMountedTab()
      return
    }
    expect(useAppStore.getState().tabsByWorktree[worktreeId] ?? []).toHaveLength(0)
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]).toBe(record)
  }
)

it.each(['unavailable inventory', 'live session'] as const)(
  'retains the record on return with %s',
  async (result) => {
    const { started, firstInventory, reads } = setupWake(result)
    const pending = wakeSleepingAgentsForWorktreeInBackground(worktreeId)
    await started.promise
    await switchAway()
    returnHome()
    firstInventory.resolve([])
    await pending
    expect(reads()).toBe(2)
    expect(useAppStore.getState().tabsByWorktree[worktreeId] ?? []).toHaveLength(0)
    expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)).toBeNull()
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]).toBeDefined()
  }
)
