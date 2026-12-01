// Perf contract for #45032: a completion-stamp-only release must not list workspace terminals for plugins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { installPluginAgentStatusForwarding } from './plugin-runtime-binding'

function harness() {
  const listTerminals = vi.fn(async () => ({ terminals: [] }))
  const emitEvent = vi.fn()
  let deliver: (enriched: EnrichedAgentHookEventPayload) => void = () => {}
  installPluginAgentStatusForwarding(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
    { listTerminals } as unknown as PluginRuntimeDelegate,
    { emitEvent, wantsEvent: () => true },
    {
      subscribeEnrichedStatus: (listener) => {
        deliver = listener
        return () => {}
      }
    },
    (enriched) => ({
      workspaceId: enriched.worktreeId ?? null,
      paneKey: enriched.paneKey,
      state: enriched.payload.state,
      receivedAt: enriched.receivedAt
    })
  )
  return { deliver: (row: EnrichedAgentHookEventPayload) => deliver(row), listTerminals, emitEvent }
}

function enriched(pane: number, turnCompletionOnly?: true): EnrichedAgentHookEventPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
  return {
    paneKey: `tab-${pane}:leaf`,
    worktreeId: `wt-${pane}`,
    connectionId: null,
    receivedAt: 4_000,
    stateStartedAt: 1_000,
    payload: { state: 'working', prompt: 'go', agentType: 'claude', turnCompletedAt: 3_000 },
    ...(turnCompletionOnly ? { turnCompletionOnly } : {})
  } as unknown as EnrichedAgentHookEventPayload
}

describe('plugin agent status forwarding work', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([100, 1_000])('lists no terminals for %i stamp-only releases', async (panes) => {
    const { deliver, listTerminals, emitEvent } = harness()
    for (let pane = 0; pane < panes; pane++) {
      deliver(enriched(pane, true))
    }
    await vi.runAllTimersAsync()
    expect(listTerminals).toHaveBeenCalledTimes(0)
    expect(emitEvent).toHaveBeenCalledTimes(0)

    deliver(enriched(7))
    await vi.runAllTimersAsync()
    expect(listTerminals).toHaveBeenCalledTimes(1)
    expect(emitEvent).toHaveBeenCalledTimes(1)
  })
})
