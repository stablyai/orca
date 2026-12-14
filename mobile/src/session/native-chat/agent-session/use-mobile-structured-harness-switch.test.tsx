import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredAgentSessionTargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  mobileHarnessSwitchUnavailableReason,
  structuredAgentSessionHostSupport,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import {
  useMobileStructuredHarnessSwitch,
  type MobileStructuredHarnessSwitch
} from './use-mobile-structured-harness-switch'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import { closeMobileNativeChatTabDraft } from '../composer/drafts/mobile-native-chat-draft-store'
import {
  readMobileNativeChatDraftTargetSelection,
  setMobileNativeChatDraftTargetSelection
} from '../composer/drafts/mobile-native-chat-draft-target'
import {
  isSavedDraftKept,
  parseSavedDrafts
} from '../composer/drafts/mobile-native-chat-saved-drafts'
import {
  structuredChatTranscriptIdentity,
  terminalChatTranscriptIdentity
} from '../transcript/persistence/mobile-native-chat-transcript-store'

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
  hostSupport?: StructuredAgentSessionHostSupport | null
  stagedTargetSelection?: StructuredAgentSessionTargetSelection | null
  mutate?: MobileStructuredAgentMutate
}

describe('useMobileStructuredHarnessSwitch', () => {
  let renderer: ReactTestRenderer | null = null
  let current: MobileStructuredHarnessSwitch | null = null

  function Harness(props: HookProps) {
    current = useMobileStructuredHarnessSwitch({
      sessionKey: props.sessionKey ?? 'session-key-1',
      sessionId: props.sessionId ?? 'session-1',
      draftScopeKey: DRAFT_SCOPE,
      activeAgent: props.activeAgent ?? 'claude',
      enabled: true,
      connected: true,
      hostSupport: props.hostSupport === undefined ? V1_HOST : props.hostSupport,
      stagedTargetSelection: props.stagedTargetSelection,
      mutate: props.mutate ?? (vi.fn() as unknown as MobileStructuredAgentMutate)
    })
    return null
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    current = null
    closeMobileNativeChatTabDraft(DRAFT_SCOPE)
  })

  it('syncs host-staged setTargetSelection, reconciles filtered replies, and cancels by switching back', async () => {
    const mutateSpy = vi.fn(async (_m: string, _fm: string, fields: Record<string, unknown>) => {
      const requested = fields.targetSelection as StructuredAgentSessionTargetSelection | null
      return {
        status: 'accepted' as const,
        value: {
          stagedTargetSelection: requested
            ? { agent: requested.agent, options: { model: 'gpt-6.3-astra' } }
            : null
        },
        sameFence: true
      }
    })
    const mutate = mutateSpy as unknown as MobileStructuredAgentMutate
    await act(async () => {
      renderer = create(createElement(Harness, { mutate, stagedTargetSelection: null }))
    })
    expect(current?.targetSelection).toEqual({ agent: 'claude' })

    await act(async () => {
      expect(
        await current?.switchTo('codex', { model: 'gpt-6.3-astra', effort: 'high' }, 'Astra')
      ).toBe(true)
    })
    expect(mutateSpy).toHaveBeenCalledWith(
      'agentSession.setTargetSelection',
      'agentSession.setTargetSelection',
      { targetSelection: { agent: 'codex', options: { model: 'gpt-6.3-astra', effort: 'high' } } },
      expect.any(Function)
    )
    expect(current?.pendingSwitch).toEqual({
      agent: 'codex',
      model: 'gpt-6.3-astra',
      modelLabel: 'Astra'
    })
    expect(current?.targetSelection).toEqual({
      agent: 'codex',
      options: { model: 'gpt-6.3-astra' }
    })

    await act(async () => {
      expect(await current?.cancelSwitch()).toBe(true)
    })
    expect(mutateSpy).toHaveBeenLastCalledWith(
      'agentSession.setTargetSelection',
      'agentSession.setTargetSelection',
      { targetSelection: null },
      expect.any(Function)
    )
    expect(current?.pendingSwitch).toBeNull()
  })

  it('rolls back optimistic state on refusal and discards late replies after scope change', async () => {
    let resolvePending: ((value: unknown) => void) | null = null
    const mutate = vi.fn(
      () => new Promise((resolve) => (resolvePending = resolve))
    ) as unknown as MobileStructuredAgentMutate
    await act(async () => {
      renderer = create(createElement(Harness, { mutate, stagedTargetSelection: null }))
    })

    let pending: Promise<boolean> | undefined
    await act(async () => {
      pending = current?.switchTo('codex', { model: 'gpt-6.3-astra' })
    })
    expect(current?.switching).toBe(true)
    expect(current?.selectedAgent).toBe('codex')
    await act(async () => {
      resolvePending?.({ status: 'rejected' })
      await pending
    })
    expect(current?.pendingSwitch).toBeNull()
    expect(current?.selectedAgent).toBe('claude')

    await act(async () => {
      pending = current?.switchTo('codex')
    })
    await act(async () => {
      renderer?.update(
        createElement(Harness, {
          sessionKey: 'session-key-2',
          sessionId: 'session-2',
          mutate,
          stagedTargetSelection: null
        })
      )
    })
    await act(async () => {
      resolvePending?.({
        status: 'accepted',
        value: { stagedTargetSelection: { agent: 'codex' } },
        sameFence: true
      })
      await pending
    })
    expect(current?.pendingSwitch).toBeNull()
    expect(current?.selectedAgent).toBe('claude')
  })

  it('persists .v2-only target-only draft fallback and auto-clears on origin change or v1 authority', async () => {
    const mutateSpy = vi.fn()
    const mutate = mutateSpy as unknown as MobileStructuredAgentMutate
    await act(async () => {
      renderer = create(createElement(Harness, { hostSupport: V2_ONLY_HOST, mutate }))
    })
    await act(async () => {
      await current?.switchTo('codex', { model: 'gpt-6.3-astra' }, 'Astra')
    })
    expect(mutateSpy).not.toHaveBeenCalled()
    const saved = readMobileNativeChatDraftTargetSelection(DRAFT_SCOPE)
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
    expect(parsed.get('tab1')?.targetSelection).toEqual(saved)
    expect(parsed.has('tab2')).toBe(false)

    await act(async () => {
      renderer?.update(
        createElement(Harness, { hostSupport: V2_ONLY_HOST, activeAgent: 'antigravity', mutate })
      )
    })
    expect(readMobileNativeChatDraftTargetSelection(DRAFT_SCOPE)).toBeUndefined()

    await act(async () => {
      setMobileNativeChatDraftTargetSelection(DRAFT_SCOPE, {
        agent: 'codex',
        pickedFromAgent: 'antigravity'
      })
    })
    await act(async () => {
      renderer?.update(
        createElement(Harness, {
          hostSupport: V1_HOST,
          activeAgent: 'antigravity',
          stagedTargetSelection: null,
          mutate
        })
      )
    })
    expect(readMobileNativeChatDraftTargetSelection(DRAFT_SCOPE)).toBeUndefined()
  })

  it('reports unavailable reasons and keeps structured transcript identity agent-invariant', () => {
    expect(
      mobileHarnessSwitchUnavailableReason({
        connected: false,
        enabled: true,
        hostSupport: V1_HOST
      })
    ).toBe('host-unreachable')
    expect(
      mobileHarnessSwitchUnavailableReason({
        connected: true,
        enabled: true,
        hostSupport: LEGACY_HOST,
        hostAppVersion: '1.4.200',
        clientAppVersion: '1.4.250'
      })
    ).toBe('host-outdated')
    expect(
      mobileHarnessSwitchUnavailableReason({
        connected: true,
        enabled: true,
        hostSupport: LEGACY_HOST,
        hostAppVersion: '1.4.250',
        clientAppVersion: '1.4.250'
      })
    ).toBe('host-unsupported')
    expect(structuredChatTranscriptIdentity('host:wt', 'session-1')).toBe(
      structuredChatTranscriptIdentity('host:wt', 'session-1')
    )
    expect(terminalChatTranscriptIdentity('host:wt', 'claude', 'session-1', '/tmp/a')).not.toBe(
      terminalChatTranscriptIdentity('host:wt', 'codex', 'session-1', '/tmp/a')
    )
  })
})
