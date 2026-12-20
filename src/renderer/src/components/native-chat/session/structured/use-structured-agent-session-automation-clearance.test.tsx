// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { automationResultNoteBody } from '../../../../../../shared/bots/bot-automation-result-note'
import {
  createNativeChatReplyTarget,
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '../../composer/reply/native-chat-reply-target'
import { useStructuredAgentSessionAutomationClearance } from './use-structured-agent-session-automation-clearance'

const scope = 'agent-session:automation-clearance'
const EPOCH = 'epoch-1'

type HookProps = {
  liveItems: AgentJournalRenderItem[]
  shownItems: AgentJournalRenderItem[]
  contextFloor?: AgentJournalCursor
}

const note = (sequence: number, readWith?: string): AgentJournalRenderItem => ({
  itemId: 'automation-1',
  sequence,
  revision: 1,
  observedAt: sequence,
  body: automationResultNoteBody({
    automationId: 'automation-a',
    automationName: 'Weekly digest',
    botName: 'Sage',
    runId: 'run-1',
    trigger: 'schedule',
    outcome: 'finished',
    result: 'Digest ready.',
    at: sequence,
    ...(readWith ? { readWith } : {})
  })
})

const divider = (sequence: number): AgentJournalRenderItem => ({
  itemId: `clear-${sequence}`,
  sequence,
  revision: 1,
  observedAt: sequence,
  body: {
    kind: 'status',
    text: 'Cleared',
    contextClear: { operationId: `clear-${sequence}`, afterFence: 0, clearedAt: sequence }
  }
})

function stageAutomationReply(): void {
  setNativeChatReplyTarget(
    scope,
    createNativeChatReplyTarget({
      messageId: 'automation-1',
      author: 'agent',
      text: 'Digest ready.',
      automationResult: true
    })
  )
}

function clearanceHook(initialProps: HookProps) {
  return renderHook(
    (current) =>
      useStructuredAgentSessionAutomationClearance({
        sessionId: 'session-1',
        epoch: EPOCH,
        composerScopeKey: scope,
        ...current
      }),
    { initialProps }
  )
}

describe('automation clearance at the composer owner', () => {
  beforeEach(() => resetNativeChatReplyTargetsForTests())
  afterEach(() => cleanup())

  it('revokes the staged quote when the row window is replaced and /clear commits', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    // The shown window is replaced: the result row is gone, only the divider remains.
    act(() => {
      hook.rerender({ liveItems: [divider(2)], shownItems: [] })
    })
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    expect(hook.result.current.automationResultCleared('automation-1')).toBe(true)
  })

  it('keeps the staged quote when /clear is refused and no divider lands', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    act(() => {
      hook.rerender({ liveItems: [note(1)], shownItems: [] })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    expect(hook.result.current.automationResultCleared('automation-1')).toBe(false)
  })

  it('keeps a read result eligible after a committed /clear', () => {
    const hook = clearanceHook({ liveItems: [note(1, 'msg-1')], shownItems: [note(1, 'msg-1')] })
    stageAutomationReply()
    act(() => {
      hook.rerender({
        liveItems: [note(1, 'msg-1'), divider(2)],
        shownItems: [divider(2)]
      })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    expect(hook.result.current.automationResultCleared('automation-1')).toBe(false)
  })

  it('detects clearance from the host floor after the source leaves the live tail', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    act(() => {
      hook.rerender({
        liveItems: [],
        shownItems: [],
        contextFloor: { epoch: EPOCH, sequence: 7 }
      })
    })
    expect(hook.result.current.automationResultCleared('automation-1')).toBe(true)
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })
})
