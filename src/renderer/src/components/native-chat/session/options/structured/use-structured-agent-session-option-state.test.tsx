// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { forgetStructuredSessionSelection } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { getDefaultSettings } from '../../../../../../../shared/orca-profiles/constants'
import type { AgentSessionOptionsResult } from '../../../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { useStructuredAgentSessionOptionState } from './use-structured-agent-session-option-state'

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async () => ({ unsubscribe: () => {} })
}))

it.each(['fails', 'returns an old forecast'])(
  'waits for fresh recovery after re-enabling the experiment when the disabled read %s',
  async (disabledRead) => {
    const originalSettings = useAppStore.getState().settings
    const settings = getDefaultSettings('/test')
    const setExperiment = (enabled: boolean) =>
      useAppStore.setState({ settings: { ...settings, experimentalAccountSwitching: enabled } })
    const options = (id: string): AgentSessionOptionsResult => ({
      models: [],
      current: {},
      acceptsImages: true,
      accountRecovery: { kind: 'account', id, turnItemId: 'cut', validUntil: 10_000 }
    })
    const fresh = Promise.withResolvers<AgentSessionOptionsResult>()
    const read = vi.mocked(callStructuredAgentSession)
    read.mockResolvedValueOnce(options('previous'))
    if (disabledRead === 'fails') {
      read.mockRejectedValueOnce(new Error('options unavailable'))
    } else {
      read.mockResolvedValueOnce(options('previous'))
    }
    read.mockReturnValue(fresh.promise)
    const target = { kind: 'local' } as const
    const sessionId = 'local-account-forecast'
    const optionCatalog = structuredAgentSessionSeedCatalog('claude')
    setExperiment(true)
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
      expect(hook.result.current.sessionSupport.accountRecovery).toMatchObject({ id: 'previous' })

      await act(async () => setExperiment(false))
      expect(hook.result.current.sessionSupport.accountRecovery).toBeUndefined()

      await act(async () => setExperiment(true))
      expect(hook.result.current.sessionSupport.accountRecovery).toBeUndefined()
      expect(hook.result.current.sessionSupport.acceptsImages).toBe(true)

      await act(async () => fresh.resolve(options('next')))
      expect(hook.result.current.sessionSupport.accountRecovery).toMatchObject({ id: 'next' })
    } finally {
      hook.unmount()
      forgetStructuredSessionSelection(sessionId, target)
      useAppStore.setState({ settings: originalSettings })
      read.mockReset()
    }
  }
)
