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
      composerScopeKey: DRAFT_SCOPE,
      activeAgent: props.activeAgent ?? 'claude',
      enabled: true,
      connected: props.connected ?? true,
      hostSupport: props.hostSupport === undefined ? V1_HOST : props.hostSupport,
      stagedTargetSelection: props.stagedTargetSelection,
      mutate: props.mutate ?? (vi.fn() as unknown as MobileStructuredAgentMutate)
    })
    return null
  }

  const mount = async (props: HookProps) => {
    await act(async () => {
      renderer = create(createElement(Harness, props))
    })
  }
  const rerender = async (props: HookProps) => {
    await act(async () => {
      renderer?.update(createElement(Harness, props))
    })
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    current = null
    closeMobileNativeChatTabDraft(DRAFT_SCOPE)
  })

  it('syncs host-staged setTargetSelection, reconciles filtered replies, and cancels by switching back', async () => {
    const mutateSpy = vi.fn(async (_m: string, _fm: string, fields: Record<string, unknown>) => {
      const req = fields.targetSelection as StructuredAgentSessionTargetSelection | null
      return {
        status: 'accepted' as const,
        value: {
          stagedTargetSelection: req
            ? { agent: req.agent, options: { model: 'gpt-6.3-astra' } }
            : null
        },
        sameFence: true
      }
    })
    const mutate = mutateSpy as unknown as MobileStructuredAgentMutate
    await mount({ mutate, stagedTargetSelection: null })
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
      () => new Promise((r) => (resolvePending = r))
    ) as unknown as MobileStructuredAgentMutate
    await mount({ mutate, stagedTargetSelection: null })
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
    await rerender({
      sessionKey: 'session-key-2',
      sessionId: 'session-2',
      mutate,
      stagedTargetSelection: null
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
    await mount({ hostSupport: V2_ONLY_HOST, mutate })
    await act(async () => {
      await current?.switchTo('codex', { model: 'gpt-6.3-astra' }, 'Astra')
    })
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
    expect(parsed.get('tab1')?.targetSelection).toEqual(saved)
    expect(parsed.has('tab2')).toBe(false)
    await rerender({ hostSupport: V2_ONLY_HOST, activeAgent: 'antigravity', mutate })
    expect(readMobileNativeChatDraftInputs(DRAFT_SCOPE).targetSelection).toBeUndefined()
    await act(async () => {
      updateMobileNativeChatDraftInputs(DRAFT_SCOPE, (c) => ({
        ...c,
        targetSelection: { agent: 'codex', pickedFromAgent: 'antigravity' }
      }))
    })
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
    const parsed = parseSavedDrafts({
      chatDrafts: { tab1: { text: '', targetSelection: { ...staged, pickedFromAgent: 'claude' } } }
    })
    expect(parsed.get('tab1')?.targetSelection?.permissionMode).toBe('accept-edits')
  })

  it('forwards or omits pickedAgent on agentSession.commands', async () => {
    const sendRequest = vi.fn(async () => ({ ok: true as const, result: { commands: [] } }))
    const client = { sendRequest } as unknown as RpcClient
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let setOpen!: (open: boolean) => void
    function CmdHarness(props: { pickedAgent?: { agent: string; permissionMode?: string } }) {
      setOpen = useMobileStructuredSessionCommands({
        client,
        hostId: 'h1',
        sessionId: 's1',
        enabled: true,
        commandsOnRequest: true,
        pickedAgent: props.pickedAgent
      }).setMenuOpen
      return null
    }
    const wrap = (pickedAgent?: { agent: string; permissionMode?: string }) =>
      createElement(QueryClientProvider, { client: qc }, createElement(CmdHarness, { pickedAgent }))
    let r: ReactTestRenderer | null = null
    await act(async () => {
      r = create(wrap())
    })
    await act(async () => setOpen(true))
    expect(sendRequest).toHaveBeenCalledWith(
      'agentSession.commands',
      { sessionId: 's1' },
      expect.any(Object)
    )
    sendRequest.mockClear()
    await act(async () => {
      r?.update(wrap({ agent: 'codex', permissionMode: 'accept-edits' }))
    })
    expect(sendRequest).toHaveBeenCalledWith(
      'agentSession.commands',
      { sessionId: 's1', pickedAgent: { agent: 'codex', permissionMode: 'accept-edits' } },
      expect.any(Object)
    )
    act(() => r?.unmount())
  })

  it('reports unavailable reasons and keeps storedTabChatTranscriptIdentity agent-invariant', () => {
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
    const baseTab = { type: 'agent-session' as const, sessionId: 'session-1', agent: 'claude' }
    expect(storedTabChatTranscriptIdentity('host', 'wt', baseTab)).toBe(
      storedTabChatTranscriptIdentity('host', 'wt', { ...baseTab, agent: 'codex' })
    )
    expect(terminalChatTranscriptIdentity('host:wt', 'claude', 'session-1', '/tmp/a')).not.toBe(
      terminalChatTranscriptIdentity('host:wt', 'codex', 'session-1', '/tmp/a')
    )
  })
})
