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
const unreadEvidence = { sequence: 1, read: false, epoch: EPOCH }

type HookProps = {
  epoch?: string
  liveItems: AgentJournalRenderItem[]
  shownItems: AgentJournalRenderItem[]
  contextFloor?: AgentJournalCursor
}

const note = (
  sequence: number,
  readWith?: string,
  itemId = 'automation-1'
): AgentJournalRenderItem => ({
  itemId,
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

function stageAutomationReply(messageId = 'automation-1'): void {
  act(() => {
    setNativeChatReplyTarget(
      scope,
      createNativeChatReplyTarget({
        messageId,
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      })
    )
  })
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
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(true)
  })

  it('keeps the staged quote when /clear is refused and no divider lands', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    act(() => {
      hook.rerender({ liveItems: [note(1)], shownItems: [] })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(false)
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
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: { sequence: 1, read: true, epoch: EPOCH }
      })
    ).toBe(false)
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
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(true)
  })

  it('revokes after the session view unmounts, /clear commits, and the session reopens', () => {
    const first = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    // The owner records the source evidence on the reply itself while it is mounted.
    expect(readNativeChatReplyTarget(scope)?.automationEvidence).toEqual(unreadEvidence)
    act(() => {
      first.unmount()
    })
    // While unmounted the /clear commits; the reopened journal no longer holds the note.
    const reopened = clearanceHook({ liveItems: [divider(2)], shownItems: [] })
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    expect(
      reopened.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(true)
  })

  it('revokes an unread quote when the epoch changes and the note is absent after a clear', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    expect(readNativeChatReplyTarget(scope)?.automationEvidence).toEqual(unreadEvidence)
    act(() => {
      hook.rerender({
        epoch: 'epoch-2',
        liveItems: [divider(2)],
        shownItems: [],
        contextFloor: { epoch: 'epoch-2', sequence: 2 }
      })
    })
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('keeps the quote when the epoch changes but the note reloads with no later clear', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    act(() => {
      hook.rerender({ epoch: 'epoch-2', liveItems: [note(1)], shownItems: [note(1)] })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
  })

  it('keeps a read quote across an epoch change even when the note is absent', () => {
    const hook = clearanceHook({ liveItems: [note(1, 'msg-1')], shownItems: [note(1, 'msg-1')] })
    stageAutomationReply()
    act(() => {
      hook.rerender({
        epoch: 'epoch-2',
        liveItems: [],
        shownItems: [],
        contextFloor: { epoch: 'epoch-2', sequence: 5 }
      })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: { sequence: 1, read: true, epoch: EPOCH }
      })
    ).toBe(false)
  })

  it('keeps an unread quote when the epoch changes with no clear in the new epoch', () => {
    const hook = clearanceHook({ liveItems: [note(1)], shownItems: [note(1)] })
    stageAutomationReply()
    // The note is merely outside the reloaded window; no /clear committed in epoch-2.
    act(() => {
      hook.rerender({ epoch: 'epoch-2', liveItems: [], shownItems: [] })
    })
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(false)
  })

  it('revokes a quote staged on a note the capped ledger already evicted, once /clear commits', () => {
    // More notes than the ledger retains: automation-1 evicts as oldest sequence.
    const notes = Array.from({ length: 100 }, (_, index) =>
      note(index + 1, undefined, `automation-${index + 1}`)
    )
    const hook = clearanceHook({ liveItems: notes, shownItems: notes })
    stageAutomationReply('automation-1')
    // Evidence comes from the items themselves, not the ledger that evicted the note.
    expect(readNativeChatReplyTarget(scope)?.automationEvidence).toEqual(unreadEvidence)
    // The /clear commits and the source is outside the live tail and the shown window.
    act(() => {
      hook.rerender({ liveItems: [divider(101)], shownItems: [] })
    })
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    expect(
      hook.result.current.automationResultCleared({
        messageId: 'automation-1',
        automationEvidence: unreadEvidence
      })
    ).toBe(true)
  })
})
