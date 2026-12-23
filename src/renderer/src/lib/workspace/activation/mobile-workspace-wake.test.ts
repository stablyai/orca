import { expect, it, onTestFinished, vi } from 'vitest'
import { takePendingBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import { registerHibernatedAgentWakeOwner } from '../../agent-session/resume/hibernated-agent-wake-owners'
import { getProviderSessionClaimKey } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { createBackgroundSleepingAgentWakeDispatcher } from '../../agent-session/resume/wake-sleeping-agents-in-background'
import { gateWorktreeAgentActivation } from './worktree-agent-activation-gate'

const worktreeId = 'repo::/workspace'
const paneKey = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70:1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'

function setupWake(result?: 'repeated' | 'live session' | 'unavailable inventory') {
  const original = useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const firstInventory = Promise.withResolvers<never[]>()
  const dispatcher = createBackgroundSleepingAgentWakeDispatcher()
  let localInventoryReads = 0
  const secondStarted = Promise.withResolvers<void>()
  const secondInventory = Promise.withResolvers<never[]>()
  onTestFinished(() => {
    firstInventory.resolve([])
    secondInventory.resolve([])
    dispatcher.dispose()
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
    dispatcher,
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

it.each(['ssh:other', 'runtime:paired'] as const)(
  'rechecks inventory after a mobile wake via %s',
  async (via) => {
    const { dispatcher, started, firstInventory, reads } = setupWake()
    dispatcher.request(worktreeId)
    await started.promise
    const pending = gateWorktreeAgentActivation(worktreeId)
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
    const { dispatcher, started, firstInventory } = setupWake()
    dispatcher.request(worktreeId)
    await started.promise
    const pending = gateWorktreeAgentActivation(worktreeId)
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
  const { dispatcher, started, firstInventory, secondStarted, secondInventory } =
    setupWake('repeated')
  dispatcher.request(worktreeId)
  await started.promise
  const first = gateWorktreeAgentActivation(worktreeId)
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
    const { dispatcher, started, firstInventory } = setupWake()
    useAppStore.setState({ activeTabTypeByWorktree: { [worktreeId]: 'editor' } })
    const desktop = gateWorktreeAgentActivation(worktreeId)
    await started.promise
    dispatcher.request(worktreeId)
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

it.each(['desktop', 'phone'] as const)(
  'only mounts the surviving phone session during %s recovery',
  async (caller) => {
    const { dispatcher, started, firstInventory } = setupWake()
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
    dispatcher.request(worktreeId)
    await started.promise
    const pending = gateWorktreeAgentActivation(worktreeId)
    await switchAway()
    if (caller === 'desktop') {
      firstInventory.resolve([])
      await pending
    }
    replaceSecond('replacement')
    returnHome()
    if (caller === 'desktop') {
      await gateWorktreeAgentActivation(worktreeId)
    } else {
      firstInventory.resolve([])
      await pending
    }
    const state = useAppStore.getState()
    const tabs = state.tabsByWorktree[worktreeId] ?? []
    expect(tabs).toHaveLength(caller === 'desktop' ? 2 : 1)
    expect(takePendingBackgroundTerminalWorktreeMount(worktreeId)?.tabIds).toEqual([tabs[0]!.id])
    expect(state.activeTabId).toBe(caller === 'desktop' ? tabs[1]!.id : null)
    expect(Boolean(state.sleepingAgentSessionsByPaneKey[secondKey])).toBe(caller === 'phone')
  }
)

it('does not attach an abandoned wake to a replacement session in the same pane', async () => {
  const { dispatcher, started, firstInventory } = setupWake()
  dispatcher.request(worktreeId)
  await started.promise
  const pending = gateWorktreeAgentActivation(worktreeId)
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

it('keeps an in-place claim while the host is away', async () => {
  const { dispatcher, started, firstInventory } = setupWake()
  const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]!
  const unregister = registerHibernatedAgentWakeOwner({
    worktreeId,
    tabId: paneKey.split(':')[0]!,
    wake: (detail) => {
      detail.wokenClaimKeys?.add(getProviderSessionClaimKey(record))
    }
  })
  onTestFinished(unregister)
  dispatcher.request(worktreeId)
  await started.promise
  const pending = gateWorktreeAgentActivation(worktreeId)
  await switchAway()
  firstInventory.resolve([])
  await pending
  returnHome()
  await gateWorktreeAgentActivation(worktreeId)
  expect(useAppStore.getState().tabsByWorktree[worktreeId] ?? []).toHaveLength(0)
  expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]).toBe(record)
})

it.each(['unavailable inventory', 'live session'] as const)(
  'retains the record on return with %s',
  async (result) => {
    const { dispatcher, started, firstInventory, reads } = setupWake(result)
    dispatcher.request(worktreeId)
    await started.promise
    const pending = gateWorktreeAgentActivation(worktreeId)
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
