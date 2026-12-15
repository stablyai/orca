// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionSeedCatalog } from '../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionRecord } from '../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../pane/ownership/native-chat-view-memory'

const state = vi.hoisted(
  (): {
    signInHandlers: Map<string, { onEvent: (result: unknown) => void }>
    catalogAnswer: AgentSessionModelCatalogResult
    catalogCalls: string[]
  } => ({
    signInHandlers: new Map(),
    catalogAnswer: {
      origin: 'unknown',
      unavailable: { reason: 'notSignedIn', account: 'system' }
    },
    catalogCalls: []
  })
)

vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', () => ({
  callAntigravityChatSignIn: vi.fn(),
  callAntigravityChatAuthDetect: vi.fn(async () => ({
    method: 'oauth-personal',
    googleSignIn: { personal: false, business: false },
    apiKey: { available: false, source: null },
    adc: { available: false, project: null }
  })),
  subscribeAntigravityChatSignIn: (
    owner: RuntimeClientTarget,
    handlers: { onEvent: (result: unknown) => void }
  ) => {
    const key = owner.kind === 'local' ? '' : owner.environmentId
    state.signInHandlers.set(key, handlers)
    return Promise.resolve({
      unsubscribe: () => {
        if (state.signInHandlers.get(key) === handlers) {
          state.signInHandlers.delete(key)
        }
      }
    })
  }
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn(async (_target, method, params: { sessionId?: string }) => {
    if (method === 'agentSession.modelCatalog') {
      state.catalogCalls.push(params.sessionId ?? '')
      return state.catalogAnswer
    }
    return {}
  })
}))

import { useHostModelCatalogUpgrade } from '../session/options/catalog/use-host-model-catalog-upgrade'
import { useNativeChatAgySignIn } from './native-chat-agy-sign-in'
import { antigravityChatSignInPrompt } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import type { AntigravityChatSignInView } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'

const HOST: RuntimeClientTarget = { kind: 'environment', environmentId: 'omarchy-test' }
const TAB_A = { tabId: 'tab-a', worktreeId: 'wt-1', conversation: 'antigravity:sess-a' }
const TAB_B = { tabId: 'tab-b', worktreeId: 'wt-1', conversation: 'antigravity:sess-b' }
const TAB_C = { tabId: 'tab-c', worktreeId: 'wt-1', conversation: 'antigravity:sess-c' }

const inTab =
  (tab: typeof TAB_A) =>
  ({ children }: { children: ReactNode }) => (
    <NativeChatViewTabContext value={tab}>{children}</NativeChatViewTabContext>
  )

const optionCatalog = structuredAgentSessionSeedCatalog('antigravity')!

function useAntigravityThread(sessionId: string, enabled: boolean, failure: unknown) {
  const signIn = useNativeChatAgySignIn('antigravity', 'system', HOST, failure, 1)
  const recordRef = useRef(createStructuredAgentSessionOptionRecord('antigravity'))
  const upgrade = useHostModelCatalogUpgrade({
    agent: 'antigravity',
    sessionId,
    target: HOST,
    optionCatalog,
    enabled,
    newLaunch: true,
    fence: 1,
    receiveCatalog: () => {},
    activeOptionRecordRef: recordRef,
    updateOptionState: () => {}
  })
  return { signIn, unavailable: upgrade.unavailable }
}

beforeEach(() => {
  state.catalogCalls = []
  state.catalogAnswer = {
    origin: 'unknown',
    unavailable: { reason: 'notSignedIn', account: 'system' }
  }
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab memory checks only tab ids.
      'wt-1': [{ id: TAB_A.tabId } as Tab, { id: TAB_B.tabId } as Tab, { id: TAB_C.tabId } as Tab]
    }
  })
})

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB_A.tabId, TAB_B.tabId, TAB_C.tabId])
})

it('clears signed-out unavailability, re-lists models, and marks prior failures signed in across threads without sending a message', async () => {
  const failure = { reason: 'notSignedIn' }
  const threadA = renderHook(() => useAntigravityThread('sess-a', true, failure), {
    wrapper: inTab(TAB_A)
  })
  const threadB = renderHook(() => useAntigravityThread('sess-b', true, failure), {
    wrapper: inTab(TAB_B)
  })
  const threadC = renderHook(() => useAntigravityThread('sess-c', true, failure), {
    wrapper: inTab(TAB_C)
  })

  const emit = (payload: Record<string, unknown>) => {
    act(() => {
      state.signInHandlers.get('omarchy-test')?.onEvent({ runtimeId: 'rt-omarchy', ...payload })
    })
  }

  emit({ revision: 1, auth: 'signedOut', flow: null })
  await waitFor(() => {
    expect(threadA.result.current.unavailable).toEqual({
      reason: 'notSignedIn',
      account: 'system'
    })
    expect(threadB.result.current.unavailable).toEqual({
      reason: 'notSignedIn',
      account: 'system'
    })
    expect(threadC.result.current.unavailable).toEqual({
      reason: 'notSignedIn',
      account: 'system'
    })
  })
  expect(threadA.result.current.signIn?.signedIn).toBe(false)
  expect(threadB.result.current.signIn?.signedIn).toBe(false)

  // Unverified signedOut -> unknown re-probes open catalogs without claiming signed in.
  state.catalogCalls = []
  emit({ revision: 2, auth: 'unknown', flow: null })
  expect(threadA.result.current.signIn?.signedIn).toBe(false)
  expect(threadB.result.current.signIn?.signedIn).toBe(false)
  await waitFor(() => {
    expect(state.catalogCalls).toContain('sess-a')
    expect(state.catalogCalls).toContain('sess-b')
    expect(threadA.result.current.unavailable).toEqual({
      reason: 'notSignedIn',
      account: 'system'
    })
  })

  // Switch away from Thread C (released while hidden) before signing in from Thread B.
  threadC.unmount()

  // Backend invalidates and now serves signed-in models when sign-in finishes.
  state.catalogCalls = []
  state.catalogAnswer = {
    origin: 'probe',
    fetchedAt: 1,
    models: [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', isDefault: true, efforts: [] }
    ]
  }
  emit({ revision: 3, auth: 'signedIn', flow: { flowId: 'flow-1', phase: 'signedIn' } })

  // Both active Thread B and split-pane Thread A drop unavailable and mark signed in immediately.
  expect(threadA.result.current.unavailable).toBeNull()
  expect(threadB.result.current.unavailable).toBeNull()
  expect(threadA.result.current.signIn?.signedIn).toBe(true)
  expect(threadB.result.current.signIn?.signedIn).toBe(true)
  await waitFor(() => {
    expect(state.catalogCalls).toContain('sess-a')
    expect(state.catalogCalls).toContain('sess-b')
  })

  // Returning to Thread C after signing in elsewhere immediately reflects signed-in state.
  const threadCReturn = renderHook(() => useAntigravityThread('sess-c', true, failure), {
    wrapper: inTab(TAB_C)
  })
  expect(threadCReturn.result.current.unavailable).toBeNull()
  expect(threadCReturn.result.current.signIn?.signedIn).toBe(true)
  await waitFor(() => expect(state.catalogCalls).toContain('sess-c'))
})

it('suppresses stale signedOut/failed sign-in banners while a session is active, while keeping idle signed-out and active sign-in flows', () => {
  const signedOutView: AntigravityChatSignInView = {
    status: 'known',
    auth: 'signedOut',
    flow: null,
    error: null,
    openFailed: false,
    retryIntent: 'signIn'
  }
  const failedView: AntigravityChatSignInView = {
    ...signedOutView,
    flow: { flowId: 'f1', phase: 'failed', error: 'Sign-in failed' }
  }
  const signingInView: AntigravityChatSignInView = {
    ...signedOutView,
    flow: { flowId: 'f2', phase: 'waiting', url: 'https://accounts.google.com/o/oauth2/auth' }
  }

  // Genuine signed-out idle sessions still show the sign-in banner.
  expect(antigravityChatSignInPrompt(signedOutView, { sessionActive: false })).toBe('signedOut')
  expect(antigravityChatSignInPrompt(failedView, { sessionActive: false })).toBe('failed')

  // An active/ready/answering session never stays stuck behind a stale signed-out or failed banner.
  expect(antigravityChatSignInPrompt(signedOutView, { sessionActive: true })).toBeNull()
  expect(antigravityChatSignInPrompt(failedView, { sessionActive: true })).toBeNull()

  // An in-progress in-app sign-in flow still renders its code entry even if a session is active.
  expect(antigravityChatSignInPrompt(signingInView, { sessionActive: true })).toBe('signingIn')
})

it.each(['claude', 'codex'] as const)(
  'a cooldown-only publication does not list %s models again',
  async (agent) => {
    const settings = getDefaultSettings('/home/test')
    const target: RuntimeClientTarget = { kind: 'local' }
    const catalog = structuredAgentSessionSeedCatalog(agent)!
    const updateOptionState = () => {}
    useAppStore.setState({ settings })
    const { unmount } = renderHook(() =>
      useHostModelCatalogUpgrade({
        agent,
        sessionId: 'cooldown',
        target,
        optionCatalog: catalog,
        enabled: true,
        newLaunch: false,
        fence: 1,
        receiveCatalog: () => {},
        activeOptionRecordRef: useRef(createStructuredAgentSessionOptionRecord(agent)),
        updateOptionState
      })
    )
    await waitFor(() => expect(state.catalogCalls).toEqual(['cooldown']))
    await act(async () => {
      useAppStore.setState({
        settings: {
          ...settings,
          accountCooldowns: { [agent]: { a: Date.parse('2099-01-01T00:00:00Z') } }
        }
      })
    })
    expect(state.catalogCalls).toEqual(['cooldown'])
    unmount()
    useAppStore.setState({ settings: null })
  }
)
