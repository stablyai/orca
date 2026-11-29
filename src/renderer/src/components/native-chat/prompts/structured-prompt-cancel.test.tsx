// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { Activity, useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ pending: [] as ((supported: boolean) => void)[] }))
const calls = vi.hoisted(
  () => [] as { target: unknown; method: string; params: Record<string, unknown> }[]
)
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionPromptCancel: () =>
    new Promise<boolean>((resolve) => probe.pending.push(resolve)),
  supportsStructuredAgentSessionQuietRepeatedStop: async () => true,
  supportsStructuredAgentSessionQuestionAnswers: async () => true
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async (
    target: unknown,
    method: string,
    params: Record<string, unknown>
  ) => {
    calls.push({ target, method, params })
    return { ok: true, replayed: false, fence: 1, cursor: { epoch: 'e', sequence: 3 }, value: {} }
  }
}))

import { structuredPromptCancel } from './structured-prompt-cancel'
import { useStructuredAgentSessionMutate } from '../session/structured/writes/use-structured-agent-session-mutate'
import {
  NativeChatPaneLifetime,
  useNativeChatPaneLifetimeOpen
} from '../pane/ownership/native-chat-pane-lifetime'
import {
  getOrCreateStructuredReadOwner,
  resetStructuredAgentSessionReadOwnersForTests,
  retireStructuredAgentSessionReadOwner,
  structuredReadOwnerKey
} from '../session/structured/read/structured-agent-session-read-owner-registry'
import type { StructuredAgentSessionReadOwner } from '../session/structured/read/structured-agent-session-read-owner-contract'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../shared/agent-session/requests/agent-session-current-requests-capability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const S = 's1'
const HOST_A: RuntimeClientTarget = { kind: 'local' }
const HOST_B: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-b' }
const prompt = { itemId: 'a1', expectedRevision: 1 }

/** A chat whose marker the host has not answered, history standing in with one whole listed card. */
function awaiting(fence = 1): StructuredAgentSessionState {
  const marker = {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId: S,
    epoch: 'e',
    publisher: 'p',
    revision: 1,
    owner: 'o',
    version: 'v1'
  }
  return {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'e',
    fence,
    cursor: { epoch: 'e', sequence: 2 },
    status: 'ready',
    items: [
      {
        itemId: 'a1',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: {
          kind: 'approval',
          title: 'Run a command?',
          detail: null,
          options: [{ id: 'allow', label: 'Allow' }],
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        }
      }
    ],
    actionablePromptIds: ['a1'],
    requestMarker: marker
  }
}

/** Registers the chat's reader on a host, holding `state`; the returned call replaces it. */
function reader(target: RuntimeClientTarget, initial: StructuredAgentSessionState) {
  let state = initial
  const owner = { getSnapshot: () => ({ state }) } as unknown as StructuredAgentSessionReadOwner
  getOrCreateStructuredReadOwner(structuredReadOwnerKey(S, target), () => owner)
  return (next: StructuredAgentSessionState) => {
    state = next
  }
}

type Cancel = ReturnType<typeof structuredPromptCancel>
let pressedCancel: Cancel | null = null

function Harness({ target }: { target: RuntimeClientTarget }): null {
  const stateRef = useRef(awaiting())
  const mutation = useStructuredAgentSessionMutate({ sessionId: S, target, stateRef })
  pressedCancel = structuredPromptCancel({
    admit: mutation.admit,
    sessionId: S,
    target,
    capturePresentation: mutation.capturePresentation
  })
  return null
}

/** The chat pane as the overlay layer mounts it: its lifetime, then effects only while shown. */
function Pane({ target, visible }: { target: RuntimeClientTarget; visible: boolean }) {
  return (
    <NativeChatPaneLifetime isVisible={visible}>
      <Activity mode={visible ? 'visible' : 'hidden'}>
        <Harness target={target} />
      </Activity>
    </NativeChatPaneLifetime>
  )
}

async function press(): Promise<Promise<unknown>> {
  let sent: Promise<unknown> = Promise.resolve()
  await act(async () => {
    sent = pressedCancel!('turn-1', prompt)
  })
  expect(probe.pending).toHaveLength(1)
  return sent
}

async function answerProbe(sent: Promise<unknown>): Promise<void> {
  await act(async () => {
    probe.pending.shift()?.(true)
    await sent
  })
}

beforeEach(() => {
  probe.pending.length = 0
  calls.length = 0
  pressedCancel = null
})
afterEach(() => {
  cleanup()
  resetStructuredAgentSessionReadOwnersForTests()
})

describe('Cancel through the real mutate and pane lifetime, across the capability probe', () => {
  it('control: unchanged, it sends exactly the pressed card to the pressed host', async () => {
    reader(HOST_A, awaiting())
    render(<Pane target={HOST_A} visible />)
    await answerProbe(await press())
    expect(calls).toHaveLength(1)
    expect(calls[0]!.target).toBe(HOST_A)
    expect(calls[0]!.method).toBe('agentSession.cancel')
    expect(calls[0]!.params).toMatchObject({
      envelope: { sessionId: S, expectedRuntimeFence: 1 },
      turnId: 'turn-1',
      prompt: { itemId: 'a1', expectedRevision: 1 }
    })
  })

  it('hidden during the probe (same pane, same chat): still the pressed card, sent once to the pressed host', async () => {
    reader(HOST_A, awaiting())
    const view = render(<Pane target={HOST_A} visible />)
    const sent = await press()
    view.rerender(<Pane target={HOST_A} visible={false} />)
    await answerProbe(sent)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.target).toBe(HOST_A)
  })

  it('closed during the probe: nothing is sent', async () => {
    reader(HOST_A, awaiting())
    const view = render(<Pane target={HOST_A} visible />)
    const sent = await press()
    view.unmount()
    retireStructuredAgentSessionReadOwner(S, HOST_A)
    await answerProbe(sent)
    expect(calls).toHaveLength(0)
  })

  it('closed and reopened on the same chat during the probe: the old press sends nothing', async () => {
    reader(HOST_A, awaiting())
    const first = render(<Pane target={HOST_A} visible />)
    const sent = await press()
    first.unmount()
    retireStructuredAgentSessionReadOwner(S, HOST_A)
    // The same chat opens again: a new pane and reader holding an identical state.
    reader(HOST_A, awaiting())
    render(<Pane target={HOST_A} visible />)
    await answerProbe(sent)
    expect(calls).toHaveLength(0)
  })

  it('moved to another host in the same reader instance during the probe: nothing is sent', async () => {
    reader(HOST_A, awaiting())
    reader(HOST_B, awaiting())
    const view = render(<Pane target={HOST_A} visible />)
    const sent = await press()
    view.rerender(<Pane target={HOST_B} visible />)
    await answerProbe(sent)
    expect(calls).toHaveLength(0)
  })

  it('a new fence on the pressed chat during the probe: nothing is sent', async () => {
    const replace = reader(HOST_A, awaiting(1))
    render(<Pane target={HOST_A} visible />)
    const sent = await press()
    replace(awaiting(2))
    await answerProbe(sent)
    expect(calls).toHaveLength(0)
  })

  it('unmounted, with the reader still registered: an answer during effect cleanup sends nothing', async () => {
    reader(HOST_A, awaiting())
    // Answers the held probe from its own unmount cleanup: after the unmount commit, before the
    // pane's lifetime retires its visits. The reader stays registered, as a group member's would.
    function AnswerOnUnmount(): null {
      useEffect(() => () => probe.pending.shift()?.(true), [])
      return null
    }
    const view = render(
      <NativeChatPaneLifetime isVisible>
        <Activity mode="visible">
          <AnswerOnUnmount />
          <Harness target={HOST_A} />
        </Activity>
      </NativeChatPaneLifetime>
    )
    const sent = await press()
    await act(async () => {
      view.unmount()
      await sent
    })
    expect(calls).toHaveLength(0)
  })
})

describe('the pane lifetime', () => {
  it('reports closed in the unmount commit, before any effect cleanup runs', () => {
    const seen: boolean[] = []
    function Watcher(): null {
      const open = useNativeChatPaneLifetimeOpen()
      useEffect(() => () => void seen.push(open()), [open])
      return null
    }
    const view = render(
      <NativeChatPaneLifetime isVisible>
        <Watcher />
      </NativeChatPaneLifetime>
    )
    view.unmount()
    expect(seen).toEqual([false])
  })

  it('stays open while the pane is only hidden', () => {
    let open: () => boolean = () => false
    function Holder(): null {
      open = useNativeChatPaneLifetimeOpen()
      return null
    }
    const view = render(
      <NativeChatPaneLifetime isVisible>
        <Holder />
      </NativeChatPaneLifetime>
    )
    view.rerender(
      <NativeChatPaneLifetime isVisible={false}>
        <Holder />
      </NativeChatPaneLifetime>
    )
    expect(open()).toBe(true)
  })
})
