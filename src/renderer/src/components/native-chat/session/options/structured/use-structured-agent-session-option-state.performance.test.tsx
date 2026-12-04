// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { forgetStructuredSessionSelection } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { getDefaultSettings } from '../../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { useStructuredAgentSessionOptionState } from './use-structured-agent-session-option-state'

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async () => ({ unsubscribe: () => {} })
}))

// #55172: A local reorder publishes one invalidation per chat, independent of saved order length.
it.each([100, 1_000])(
  'refreshes a local chat after saving a reorder of %i accounts',
  async (size) => {
    const originalSettings = useAppStore.getState().settings
    const ordered = Array.from({ length: size }, (_, index) => `account-${index}`)
    let hostOrder = ordered
    let reads = 0
    let orderEntriesRead = 0
    const observedOrder = (ids: string[]) => {
      const observed = ids.slice()
      ids.forEach((id, index) => {
        Object.defineProperty(observed, index, {
          get() {
            orderEntriesRead++
            return id
          }
        })
      })
      return observed
    }
    let settings: GlobalSettings = {
      ...getDefaultSettings('/test'),
      experimentalAccountSwitching: true,
      providerAccountOrder: { claude: observedOrder(ordered) }
    }
    useAppStore.setState({ settings })
    vi.stubGlobal('api', {
      settings: {
        set: async (updates: Partial<GlobalSettings>) => {
          hostOrder = updates.providerAccountOrder?.claude ?? hostOrder
          settings = {
            ...settings,
            ...updates,
            providerAccountOrder: { claude: observedOrder(hostOrder) }
          }
          return settings
        }
      }
    })
    vi.mocked(callStructuredAgentSession).mockImplementation(async () => {
      reads++
      return {
        models: [],
        current: {},
        accountRecovery: {
          kind: 'account',
          id: hostOrder[0],
          turnItemId: 'cut',
          validUntil: Number.MAX_SAFE_INTEGER
        }
      }
    })
    const target = { kind: 'local' } as const
    const sessionId = `local-reorder-${size}`
    const optionCatalog = structuredAgentSessionSeedCatalog('claude')
    const hook = renderHook(() =>
      useStructuredAgentSessionOptionState({
        agent: 'claude',
        transportEnabled: true,
        optionCatalog,
        identity: sessionId,
        fence: 1,
        sessionId,
        target,
        newLaunch: false,
        seedsModel: false,
        providerVisible: true,
        providerStarting: false,
        hostOptionStamp: '',
        readsBeforeStart: true,
        turnId: null,
        unloadedTurnRevisions: undefined
      })
    )
    try {
      await act(async () => {})
      expect(hook.result.current.sessionSupport.accountRecovery).toMatchObject({ id: 'account-0' })
      const readsBeforeSave = reads
      await act(async () => {
        await useAppStore.getState().updateSettingsOrThrow({ uiLanguage: 'en' })
      })
      expect(reads).toBe(readsBeforeSave)
      await act(async () => {
        const next = [ordered[1], ordered[0], ...ordered.slice(2)]
        await useAppStore
          .getState()
          .updateSettingsOrThrow({ providerAccountOrder: { claude: next } })
      })
      expect(hook.result.current.sessionSupport.accountRecovery).toMatchObject({ id: 'account-1' })
      expect({ reads: reads - readsBeforeSave, orderEntriesRead }).toEqual({
        reads: 1,
        orderEntriesRead: 0
      })
    } finally {
      hook.unmount()
      forgetStructuredSessionSelection(sessionId, target)
      useAppStore.setState({ settings: originalSettings })
      vi.unstubAllGlobals()
      vi.mocked(callStructuredAgentSession).mockReset()
    }
  }
)
