// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../../../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type {
  AgentSessionMutationResult,
  AgentSessionOptionResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import { useStructuredAgentSessionOptions } from './use-structured-agent-session-options'

const { callSession } = vi.hoisted(() => ({
  callSession: vi.fn<(target: unknown, method: string, params?: unknown) => Promise<unknown>>()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callSession
}))

vi.mock('../catalog/use-host-model-catalog-upgrade', () => ({
  useHostModelCatalogUpgrade: () => ({ unavailable: null, demandModelCatalog: () => {} })
}))

vi.mock('../../../host-access/native-chat-cli-update', () => ({
  useNativeChatCliUpdate: () => null,
  sessionOptionsCliUpdateFromView: () => undefined
}))

vi.mock('@/runtime/native-chat/agent-catalogs/use-host-structured-agent', () => ({
  useHostStructuredAgent: () => null,
  structuredAgentSteerInterrupts: () => false
}))

vi.mock('../../status/structured-agent-session-status-hooks', () => ({
  useStructuredAgentSessionPermissionStatus: () => ({
    permissionReport: null,
    launchPermissionMode: undefined,
    runningPermissionMode: undefined,
    observation: null
  })
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => false,
  useStructuredAgentSessionOwnPermissionState: () => 'unknown',
  structuredAgentSessionHostKey: () => 'local'
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(() => {
  cleanup()
  callSession.mockReset()
})

const OPTIONS_MODELS: AgentSessionOptionsResult['models'] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    isDefault: true,
    defaultEffort: 'medium',
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' }
    ]
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ]
  }
]

const optionsAnswer = (model: string, effort: string): AgentSessionOptionsResult => ({
  models: OPTIONS_MODELS,
  current: {
    model,
    effort,
    acceptedInputSources: { model: 'saved', effort: 'saved' },
    defaulted: []
  },
  acceptsImages: true
})

it('keeps isOptionSettling true after setOption resolves until agentSession.options retires the overlay', async () => {
  const optionsDeferred: { resolve: (value: AgentSessionOptionsResult) => void }[] = []
  const setOptionDeferred: {
    resolve: (value: AgentSessionMutationResult<AgentSessionOptionResult>) => void
  }[] = []

  callSession.mockImplementation((_target, method) => {
    if (method === 'agentSession.options') {
      return new Promise<AgentSessionOptionsResult>((resolve) => {
        optionsDeferred.push({ resolve })
      })
    }
    if (method === 'agentSession.setOption') {
      return new Promise<AgentSessionMutationResult<AgentSessionOptionResult>>((resolve) => {
        setOptionDeferred.push({ resolve })
      })
    }
    return Promise.resolve({ ok: true })
  })

  const { result } = renderHook(() =>
    useStructuredAgentSessionOptions({
      agent: 'antigravity',
      sessionId: 'session-settling-lifecycle',
      target: { kind: 'local' },
      transportEnabled: true,
      isVisible: true,
      providerVisible: true,
      fence: 1,
      turnId: null,
      unloadedTurnRevisions: undefined,
      mutate: vi.fn()
    })
  )

  // Initial options read settles Neon XHigh; nothing is settling.
  await waitFor(() => expect(optionsDeferred).toHaveLength(1))
  await act(async () => {
    optionsDeferred.shift()!.resolve(optionsAnswer('gemini-4-neon', 'xhigh'))
  })
  const surface = () => result.current.optionSurface
  expect(surface().isOptionSettling?.('model')).toBe(false)

  // Start switching Neon -> Carbon (RPC 1 in flight).
  let setDone = false
  let setPromise!: Promise<unknown>
  act(() => {
    setPromise = surface()
      .setOption('model', 'gemini-4-carbon')
      .then(() => {
        setDone = true
      })
  })
  await waitFor(() => expect(setOptionDeferred).toHaveLength(1))
  expect(surface().isOptionSettling?.('model')).toBe(true)
  expect(surface().isOptionSettling?.('effort')).toBe(false)

  // Resolve RPC 1 (agentSession.setOption) while holding RPC 2 (agentSession.options) pending.
  await act(async () => {
    setOptionDeferred.shift()!.resolve({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: '1', sequence: 1 },
      value: { key: 'model', value: 'gemini-4-carbon', options: { model: 'gemini-4-carbon' } }
    })
    await setPromise
  })
  expect(setDone).toBe(true)
  await waitFor(() => expect(optionsDeferred).toHaveLength(1))
  // Frame T2: setOption already resolved, but overlay stays active until options read retires it.
  expect(surface().isOptionSettling?.('model')).toBe(true)

  // Resolve RPC 2 (agentSession.options) -> read-owner retires controller overlay (Frame T3).
  await act(async () => {
    optionsDeferred.shift()!.resolve(optionsAnswer('gemini-4-carbon', 'high'))
  })
  expect(surface().isOptionSettling?.('model')).toBe(false)
  const effort = result.current.optionSnapshot.find((row) => row.id === 'effort')
  expect(effort?.kind.type === 'select' ? effort.kind.currentValue : undefined).toBe('high')
})
