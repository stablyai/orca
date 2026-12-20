import { inFlightKey } from '../composer/delivery/mobile-native-chat-send-key'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { preWorkAgent } from './mobile-structured-agent-session-working'
import { translate } from '../../../i18n/mobile-i18n'
import { mobileNativeChatEmptyState } from '../transcript/projection/mobile-native-chat-render-data'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredAgentSessionTargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionStagedTargetSelection } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  mobileHarnessSwitchUnavailableReason,
  structuredAgentSessionHostSupport,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import { useMobileStructuredHarnessSwitch } from './use-mobile-structured-harness-switch'
import type { MobileStructuredHarnessSwitch } from './mobile-structured-agent-session-contract'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import type { StructuredAgentSessionMutationResult } from './mobile-structured-agent-session-rpc'
import {
  closeMobileNativeChatTabDraft,
  returnMobileNativeChatInFlightSend
} from '../composer/drafts/mobile-native-chat-draft-store'
import { registerSavedMobileNativeChatInFlightSends } from '../composer/delivery/mobile-native-chat-in-flight-sends'
import { readMobileNativeChatOfflineSends } from '../composer/delivery/mobile-native-chat-offline-sends'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import {
  isSavedDraftKept,
  parseSavedDrafts
} from '../composer/drafts/mobile-native-chat-saved-drafts'
import {
  storedTabChatTranscriptIdentity,
  terminalChatTranscriptIdentity
} from '../transcript/persistence/mobile-native-chat-transcript-store'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useMobileStructuredSessionCommands } from '../composer/commands/use-mobile-structured-session-commands'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const DRAFT_SCOPE = 'host-1\0wt-1\0tab-1'
const V1_HOST = structuredAgentSessionHostSupport([
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY
])
const V2_ONLY_HOST = structuredAgentSessionHostSupport([AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY])
const LEGACY_HOST = structuredAgentSessionHostSupport([])

type HookProps = {
  sessionKey?: string
  sessionId?: string | null
  activeAgent?: string | null
  connected?: boolean
  hostSupport?: StructuredAgentSessionHostSupport | null
  stagedTargetSelection?: StructuredAgentSessionStagedTargetSelection | null
  mutate?: MobileStructuredAgentMutate
}

const noopMutate: MobileStructuredAgentMutate = async () => ({ status: 'rejected' })
const stubMutate =
  (
    impl: (
      ...a: [string, string, Record<string, unknown>]
    ) => Promise<StructuredAgentSessionMutationResult<unknown>>
  ): MobileStructuredAgentMutate =>
  (m, fm, f) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns AgentSessionTargetSelectionResult.
    impl(m, fm, f) as Promise<never>
const targetAgentOf = (v: unknown) =>
  typeof v === 'object' && v !== null && 'agent' in v && typeof v.agent === 'string'
    ? v.agent
    : null

describe('useMobileStructuredHarnessSwitch', () => {
  let renderer: ReactTestRenderer | null = null
  let current: MobileStructuredHarnessSwitch | null = null

  function Harness(props: HookProps) {
    current = useMobileStructuredHarnessSwitch({
      sessionKey: props.sessionKey ?? 'session-key-1',
      sessionId: props.sessionId ?? 'session-1',
      composerScopeKey: DRAFT_SCOPE,
      activeAgent: props.activeAgent ?? 'claude',
      enabled: true,
      connected: props.connected ?? true,
      hostSupport: props.hostSupport === undefined ? V1_HOST : props.hostSupport,
      stagedTargetSelection: props.stagedTargetSelection,
      mutate: props.mutate ?? noopMutate
    })
    return null
  }

  const mount = (props: HookProps) =>
    act(async () => void (renderer = create(createElement(Harness, props))))
  const rerender = (props: HookProps) =>
    act(async () => void renderer?.update(createElement(Harness, props)))

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = current = null
    closeMobileNativeChatTabDraft(DRAFT_SCOPE)
  })

  it('greets the picked harness through model changes and a switch back', async () => {
    await mount({ stagedTargetSelection: null })
    const state = { ...EMPTY_STRUCTURED_AGENT_SESSION, status: 'ready' as const }
    const transcript = { messages: [], clearing: false }
    const preview = (hasOlder = false, savedAt: number | null = null) =>
      preWorkAgent(
        { state: { ...state, hasOlder }, savedAt },
        transcript,
        false,
        { cards: [] },
        current!
      )
    const greeting = () =>
      mobileNativeChatEmptyState(
        'ready',
        current?.pickedTargetSelection?.agent ?? 'claude',
        translate
      )
    expect(greeting()?.agent).toBe('claude')
    for (const [agent, model, label] of [
      ['codex', 'first', 'Codex'],
      ['codex', 'second', 'Codex'],
      ['gemini', 'third', 'Gemini'],
      ['claude', 'original', 'Claude']
    ] as const) {
      await rerender({ stagedTargetSelection: { agent, options: { model } } })
      expect(preview()).toBe(agent === 'claude' ? null : agent)
      expect(preview(true)).toBeNull()
      expect(preview(false, 123)).toBeNull()
      expect(greeting()).toMatchObject({ agent, title: `Start a chat with ${label}` })
    }
  })

  it('syncs host-staged setTargetSelection, reconciles filtered replies, and cancels by switching back', async () => {
    const mutateSpy = vi.fn(async (_m: string, _fm: string, fields: Record<string, unknown>) => {
      const a = targetAgentOf(fields.targetSelection)
      return {
        status: 'accepted' as const,
        value: {
          stagedTargetSelection: a ? { agent: a, options: { model: 'gpt-6.3-astra' } } : null
        },
        sameFence: true
      }
    })
    await mount({ mutate: stubMutate(mutateSpy), stagedTargetSelection: null })
    expect(current?.targetSelection).toEqual({ agent: 'claude' })
    await act(async () =>
      expect(
        await current?.switchTo('codex', { model: 'gpt-6.3-astra', effort: 'high' }, 'Astra')
      ).toBe(true)
    )
    const m = 'agentSession.setTargetSelection'
    expect(mutateSpy).toHaveBeenCalledWith(m, m, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.3-astra', effort: 'high' } }
    })
    expect([current?.pendingSwitch, current?.targetSelection]).toEqual([
      { agent: 'codex', model: 'gpt-6.3-astra', modelLabel: 'Astra' },
      { agent: 'codex', options: { model: 'gpt-6.3-astra' } }
    ])
    await act(async () => expect(await current?.cancelSwitch()).toBe(true))
    expect(mutateSpy).toHaveBeenLastCalledWith(m, m, { targetSelection: null })
    expect(current?.pendingSwitch).toBeNull()
  })

  it('names the host-staged model and where an outside change came from', async () => {
    const cliStage = {
      agent: 'codex',
      options: { model: 'gpt-6.3-astra' },
      modelLabel: 'GPT-6.3 Astra',
      changedBy: { at: 1, via: 'cli' as const }
    }
    await mount({ stagedTargetSelection: cliStage })
    expect(current?.pendingSwitch).toMatchObject({ modelLabel: 'GPT-6.3 Astra', changedVia: 'cli' })
    expect(current?.targetModelLabel).toBe('GPT-6.3 Astra')
    const { modelLabel: _, ...unlabeled } = cliStage
    await rerender({
      stagedTargetSelection: { ...unlabeled, changedBy: { at: 2, via: 'settings' } }
    })
    expect(current?.pendingSwitch?.changedVia).toBe('settings')
    expect(current?.targetModelLabel).toBeTruthy()
    expect(current?.targetModelLabel).not.toBe('gpt-6.3-astra')
  })

  it('rolls back optimistic state on refusal and discards late replies after scope change', async () => {
    let resolvePending: ((value: StructuredAgentSessionMutationResult<unknown>) => void) | null =
      null
    const mutate = stubMutate(() => new Promise((r) => (resolvePending = r)))
    await mount({ mutate, stagedTargetSelection: null })
    let pending: Promise<boolean> | undefined
    await act(async () => void (pending = current?.switchTo('codex', { model: 'gpt-6.3-astra' })))
    expect([current?.switching, current?.selectedAgent]).toEqual([true, 'codex'])
    await act(async () => void (resolvePending?.({ status: 'rejected' }), await pending))
    expect([current?.pendingSwitch, current?.selectedAgent]).toEqual([null, 'claude'])
    await act(async () => void (pending = current?.switchTo('codex')))
    await rerender({ sessionKey: 'k2', sessionId: 's2', mutate, stagedTargetSelection: null })
    const accepted = {
      status: 'accepted' as const,
      value: { stagedTargetSelection: { agent: 'codex' } },
      sameFence: true
    }
    await act(async () => void (resolvePending?.(accepted), await pending))
    expect([current?.pendingSwitch, current?.selectedAgent]).toEqual([null, 'claude'])
  })

  it('persists .v2-only target-only draft fallback and auto-clears on origin change or v1 authority', async () => {
    const mutateSpy = vi.fn(noopMutate)
    const mutate = stubMutate(mutateSpy)
    await mount({ hostSupport: V2_ONLY_HOST, mutate })
    await act(
      async () => void (await current?.switchTo('codex', { model: 'gpt-6.3-astra' }, 'Astra'))
    )
    expect(mutateSpy).not.toHaveBeenCalled()
    const saved = readMobileNativeChatDraftInputs(DRAFT_SCOPE).targetSelection
    expect(saved).toEqual({
      agent: 'codex',
      options: { model: 'gpt-6.3-astra' },
      modelLabel: 'Astra',
      pickedFromAgent: 'claude'
    })
    expect(
      isSavedDraftKept({
        text: '',
        skills: [],
        images: [],
        files: [],
        inFlight: [],
        targetSelection: saved
      })
    ).toBe(true)
    const parsed = parseSavedDrafts({
      chatDrafts: {
        tab1: { text: '', targetSelection: saved },
        tab2: { text: '', targetSelection: { agent: 'codex' } }
      }
    })
    expect([parsed.get('tab1')?.targetSelection, parsed.has('tab2')]).toEqual([saved, false])
    await rerender({ hostSupport: V2_ONLY_HOST, activeAgent: 'antigravity', mutate })
    expect(readMobileNativeChatDraftInputs(DRAFT_SCOPE).targetSelection).toBeUndefined()
    await act(async () =>
      updateMobileNativeChatDraftInputs(DRAFT_SCOPE, (c) => ({
        ...c,
        targetSelection: { agent: 'codex', pickedFromAgent: 'antigravity' }
      }))
    )
    await rerender({
      hostSupport: V1_HOST,
      activeAgent: 'antigravity',
      stagedTargetSelection: null,
      mutate
    })
    expect(readMobileNativeChatDraftInputs(DRAFT_SCOPE).targetSelection).toBeUndefined()
  })

  it('omits targetSelection on cold-open, preserves staged target across disconnect, and preserves permissionMode', async () => {
    await mount({ stagedTargetSelection: undefined })
    expect(current?.targetSelection).toBeUndefined()
    const staged: StructuredAgentSessionTargetSelection = {
      agent: 'codex',
      options: { model: 'gpt-6.3-astra' },
      permissionMode: 'accept-edits'
    }
    await rerender({ stagedTargetSelection: staged })
    expect(current?.pickedTargetSelection).toEqual(staged)
    await rerender({ connected: false, stagedTargetSelection: undefined })
    expect(current?.pickedTargetSelection).toEqual(staged)
    expect(current?.targetSelection).toBeUndefined()
    await act(async () => expect(await current?.cancelSwitch()).toBe(true))
    expect(current?.pickedTargetSelection).toBeUndefined()
    expect(readMobileNativeChatDraftInputs(DRAFT_SCOPE).targetSelectionTouched).toBe(true)
    const parsed = parseSavedDrafts({
      chatDrafts: {
        tab1: {
          text: '',
          targetSelection: { ...staged, pickedFromAgent: 'claude' },
          inFlight: [
            {
              id: 'if-1',
              kind: 'structured',
              text: 'hi',
              normalizedText: 'hi',
              sessionId: 's1',
              baselineTailMessageId: null,
              targetSelection: { agent: 'codex' }
            }
          ]
        }
      }
    })
    const tab1 = parsed.get('tab1')
    expect([tab1?.targetSelection?.permissionMode, tab1?.inFlight[0]?.targetSelection]).toEqual([
      'accept-edits',
      { agent: 'codex' }
    ])
    registerSavedMobileNativeChatInFlightSends(DRAFT_SCOPE, tab1?.inFlight ?? [])
    returnMobileNativeChatInFlightSend(inFlightKey(DRAFT_SCOPE, tab1!.inFlight[0]!))
    expect(readMobileNativeChatOfflineSends(DRAFT_SCOPE)[0]).toMatchObject({
      text: 'hi',
      paused: 'failed',
      targetSelection: { agent: 'codex' }
    })
  })

  it('forwards or omits pickedAgent on agentSession.commands', async () => {
    const sendRequest = vi.fn(async (_m: string, _p?: unknown, _o?: unknown) => ({
      id: '1',
      ok: true as const,
      result: { commands: [] }
    }))
    const noop = () => {}
    const client: RpcClient = {
      sendRequest,
      subscribe: () => noop,
      updateTerminalSubscriptionViewport: noop,
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => 0,
      onStateChange: () => noop,
      notifyForeground: noop,
      close: noop
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let setOpen!: (open: boolean) => void
    const Cmd = (p: { pickedAgent?: { agent: string; permissionMode?: string } }) => (
      (setOpen = useMobileStructuredSessionCommands({
        client,
        hostId: 'h1',
        sessionId: 's1',
        enabled: true,
        commandsOnRequest: true,
        pickedAgent: p.pickedAgent
      }).setMenuOpen),
      null
    )
    const wrap = (pickedAgent?: { agent: string; permissionMode?: string }) =>
      createElement(QueryClientProvider, { client: qc }, createElement(Cmd, { pickedAgent }))
    let r: ReactTestRenderer | null = null
    await act(async () => void (r = create(wrap())))
    await act(async () => setOpen(true))
    expect(sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      'agentSession.commands',
      { sessionId: 's1' }
    ])
    sendRequest.mockClear()
    const picked = { agent: 'codex', permissionMode: 'accept-edits' }
    await act(async () => void r?.update(wrap(picked)))
    expect(sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      'agentSession.commands',
      { sessionId: 's1', pickedAgent: picked }
    ])
    act(() => r?.unmount())
  })

  it('reports unavailable reasons and keeps storedTabChatTranscriptIdentity agent-invariant', () => {
    const r = mobileHarnessSwitchUnavailableReason
    const skew = {
      connected: true,
      enabled: true,
      hostSupport: LEGACY_HOST,
      clientAppVersion: '1.4.250'
    }
    expect([
      r({ connected: false, enabled: true, hostSupport: V1_HOST }),
      r({ ...skew, hostAppVersion: '1.4.200' }),
      r({ ...skew, hostAppVersion: '1.4.250' })
    ]).toEqual(['host-unreachable', 'host-outdated', 'host-unsupported'])
    const tab = { type: 'agent-session' as const, sessionId: 's1', agent: 'claude' }
    expect(storedTabChatTranscriptIdentity('h', 'w', tab)).toBe(
      storedTabChatTranscriptIdentity('h', 'w', { ...tab, agent: 'codex' })
    )
    expect(terminalChatTranscriptIdentity('h:w', 'claude', 's1', '/tmp/a')).not.toBe(
      terminalChatTranscriptIdentity('h:w', 'codex', 's1', '/tmp/a')
    )
  })
})
