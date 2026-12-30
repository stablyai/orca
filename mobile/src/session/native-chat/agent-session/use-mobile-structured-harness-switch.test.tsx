import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredAgentSessionStagedTargetSelection } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  structuredAgentSessionHostSupport,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import { useMobileStructuredHarnessSwitch } from './use-mobile-structured-harness-switch'
import type { MobileStructuredHarnessSwitch } from './mobile-structured-agent-session-contract'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import type { StructuredAgentSessionMutationResult } from './mobile-structured-agent-session-rpc'
import { closeMobileNativeChatTabDraft } from '../composer/drafts/mobile-native-chat-draft-store'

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

describe('useMobileStructuredHarnessSwitch', () => {
  let renderer: ReactTestRenderer | null = null
  let current: MobileStructuredHarnessSwitch | null = null

  function Harness(props: HookProps) {
    current = useMobileStructuredHarnessSwitch({
      client: null,
      sessionKey: props.sessionKey ?? 'session-key-1',
      sessionId: props.sessionId ?? 'session-1',
      composerScopeKey: DRAFT_SCOPE,
      activeAgent: props.activeAgent ?? 'claude',
      enabled: true,
      connected: props.connected ?? true,
      hostSupport: props.hostSupport === undefined ? V1_HOST : props.hostSupport,
      stagedTargetSelection: props.stagedTargetSelection,
      mutate: props.mutate ?? noopMutate,
      onSendError: () => {}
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
})
