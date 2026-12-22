import { describe, expect, it, vi } from 'vitest'
import type { ElicitationRequest } from '@anthropic-ai/claude-agent-sdk'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalTimelineItemResolution } from '../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import { resolveUrlApprovalSubject } from '../../../native-chat/agent-session-timeline/provider-timeline-writer-resolution'
import { claudeElicitationForm } from './claude-mcp-elicitation'
import { ClaudePromptRegistry } from './claude-prompt-registry'
import { claudeLaunchPermissions } from './claude-structured-inbound-control'
import { ClaudeJournalPrompts } from '../journal/claude-structured-journal-prompts'
import { claudePromptIdentity } from '../journal/claude-structured-prompt-items'
import {
  buildClaudePromptReply,
  claudePromptCancelRoute,
  claudePromptDismissal
} from '../journal/claude-structured-prompt-replies'
import { CLAUDE_AGENT_ENDED_ABORT } from '../../claude-agent-ended-abort'

const FORM: ElicitationRequest = {
  serverName: 'deploy',
  message: 'Where?',
  mode: 'form',
  requestedSchema: {
    type: 'object',
    properties: { t: { type: 'string', enum: ['a', 'b'] }, n: { type: 'integer' } },
    required: ['t', 'n']
  }
}

const launch = (readOnly?: 'look-around') => {
  const prompts = new ClaudePromptRegistry()
  const emit = vi.fn()
  const opts = { options: {}, providerSessionId: 'p1', ...(readOnly ? { readOnly } : {}) }
  const { handlers } = claudeLaunchPermissions({ sessionId: 's1', prompts, emit }, opts)
  return { prompts, emit, onElicitation: handlers.onElicitation! }
}
const sig = new AbortController().signal
const itemIdOf = (k: string) =>
  agentJournalItemKey(claudePromptIdentity({ sessionId: 's1', promptKey: k }))

describe('claudeElicitationForm', () => {
  it('maps confirmations; declines unsafe or cut-off requests; pairs _other', () => {
    const c = claudeElicitationForm({ serverName: 'gh', message: 'OK?', displayName: ' ' })!
    expect(c.body).toMatchObject({
      kind: 'approval',
      title: 'gh is asking for your OK',
      personOnly: true
    })
    expect(c.reply({ kind: 'option', optionId: 'accept' })).toEqual({
      action: 'accept',
      content: {}
    })
    expect(c.reply({ kind: 'option', optionId: 'decline' })).toEqual({ action: 'decline' })
    expect(() => c.reply({ kind: 'option', optionId: 'allow' })).toThrow()

    const s = { type: 'string' }
    const five = { f0: s, f1: s, f2: s, f3: s, f4: s }
    const enum65 = Array.from({ length: 65 }, (_, i) => `v${i}`)
    for (const bad of [
      { mode: 'url' as const, url: 'file:///etc/passwd', elicitationId: 'e1' },
      { requestedSchema: { type: 'string' } },
      { requestedSchema: { type: 'object', properties: {}, required: ['token'] } },
      { requestedSchema: { type: 'object', properties: { name: s }, required: ['token'] } },
      { requestedSchema: { type: 'object', properties: { pick: { ...s, enum: enum65 } } } },
      { requestedSchema: { type: 'object', properties: five, required: ['f0', 'f1', 'f2', 'f3'] } }
    ]) {
      expect(claudeElicitationForm({ serverName: 's', message: 'm', ...bad })).toBeNull()
    }
    expect(
      claudeElicitationForm(JSON.parse('{"serverName":"s","message":"m","mode":"oauth"}'))
    ).toBeNull()
    const paired = claudeElicitationForm({
      serverName: 's',
      message: 'm',
      requestedSchema: {
        type: 'object',
        properties: { f0: s, f1: s, f2: s, r: { type: 'string', enum: ['eu', 'us'] }, r_other: s },
        required: ['f0', 'f1', 'f2']
      }
    })
    expect(paired?.body.kind === 'question' ? paired.body.questions : []).toHaveLength(4)
  })
})

describe('claudeElicitationForm "other" box', () => {
  // The same shape as Droid's AskUser: an "other" choice and its `<key>_other` text box.
  const form = claudeElicitationForm({
    serverName: 's',
    message: 'Which region?',
    requestedSchema: {
      type: 'object',
      properties: {
        region: {
          type: 'string',
          oneOf: [
            { const: 'eu-1', title: 'Europe' },
            { const: 'us-1', title: 'America' },
            { const: 'other', title: 'Other' }
          ]
        },
        region_other: { type: 'string' }
      },
      required: ['region']
    }
  })!
  const send = (optionIds: string[], other?: string) =>
    form.reply({
      kind: 'answers',
      answers: [{ questionId: 'q1', optionIds, ...(other === undefined ? {} : { other }) }]
    })

  it('sends a pick, a note, or both as the form content Claude gets back', () => {
    expect(send(['o2'])).toEqual({ action: 'accept', content: { region: 'us-1' } })
    expect(send([], ' Seoul ')).toEqual({
      action: 'accept',
      content: { region: 'other', region_other: ' Seoul ' }
    })
    // A pick with a note goes as "other", the picked title leading the trimmed note.
    expect(send(['o2'], ' Seoul ')).toEqual({
      action: 'accept',
      content: { region: 'other', region_other: 'America, Seoul' }
    })
  })
})

describe('Claude elicitation invariants', () => {
  it('declines in read-only sessions without emitting a card', async () => {
    const ro = launch('look-around')
    expect(await ro.onElicitation(FORM, { signal: sig, requestId: 'r0' })).toEqual({
      action: 'decline'
    })
    expect(ro.emit).not.toHaveBeenCalled()
  })

  it('settles answers/cancel, marks agentEnded aborts, and routes cancel to dismiss without Stop', async () => {
    const { prompts, emit, onElicitation } = launch()
    const accepted = onElicitation(FORM, { signal: sig, requestId: 'r1' })
    const p1 = prompts.find('mcp-elicitation:r1')!.prompt
    p1.settle(
      buildClaudePromptReply(p1, {
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['o2'] },
          { questionId: 'q2', optionIds: [], other: '3' }
        ]
      })
    )
    expect(await accepted).toEqual({ action: 'accept', content: { t: 'b', n: 3 } })

    const dismissed = onElicitation(FORM, { signal: sig, requestId: 'r2' })
    const p2 = prompts.find('mcp-elicitation:r2')!.prompt
    p2.settle(claudePromptDismissal(p2))
    expect(await dismissed).toEqual({ action: 'cancel' })

    const ac = new AbortController()
    const ended = onElicitation(FORM, { signal: ac.signal, requestId: 'r3' })
    const p3 = prompts.find('mcp-elicitation:r3')!.prompt
    const itemId = itemIdOf(p3.promptKey)
    prompts.bindJournalItemId(itemId, p3.promptKey)
    const route = claudePromptCancelRoute(new Map([['s1', { prompts }]]))
    const body = p3.elicitation!.body
    expect(route({ sessionId: 's1', itemId, prompt: body })).toEqual({ kind: 'dismiss' })
    ac.abort(CLAUDE_AGENT_ENDED_ABORT)
    expect(await ended).toBeNull()
    expect(route({ sessionId: 's1', itemId, prompt: body })).toEqual({ kind: 'dismiss' })
    expect(emit).toHaveBeenLastCalledWith({
      type: 'prompt-cancelled',
      sessionId: 's1',
      promptKey: 'mcp-elicitation:r3',
      agentEnded: true
    })
    expect(route({ sessionId: 's1', itemId: itemIdOf('ask-1'), prompt: body })).toEqual({
      kind: 'stop'
    })
  })

  it('revises opened URL cards on elicitation_complete and ignores declined/pending cards', () => {
    const revisions: JournalTimelineItemResolution[] = []
    const noop = () => {}
    const jp = new ClaudeJournalPrompts({
      sink: {
        appendItem: noop,
        appendTombstone: noop,
        publish: noop,
        tryReviseResolvedItemAndPublish: (_b, r) => (revisions.push(r), { accepted: true })
      },
      turnScope: () => ({ kind: 'thread' })
    })
    const { prompts, onElicitation } = launch()
    const open = (requestId: string, elicitationId: string) => {
      const req: ElicitationRequest = {
        serverName: 'lin',
        message: 'Sign in',
        mode: 'url',
        url: 'https://linear.app/oauth',
        elicitationId
      }
      void onElicitation(req, { signal: sig, requestId })
      const prompt = prompts.find(`mcp-elicitation:${requestId}`)!.prompt
      jp.handle({ type: 'prompt', sessionId: 's1', prompt })
      return prompt
    }
    const done = (elicitation_id: string, at: number) =>
      jp.completeElicitation(
        { type: 'system', subtype: 'elicitation_complete', mcp_server_name: 'lin', elicitation_id },
        at
      )
    jp.resolve(open('u1', 'e1').promptKey, true)
    expect(done('e1', 5000)).toBe(true)
    const u2 = open('u2', 'e2')
    expect(done('e2', 6000)).toBe(true)
    expect(revisions).toHaveLength(1)
    jp.resolve(u2.promptKey, true)
    jp.resolve(open('u3', 'e3').promptKey, false)
    expect(done('e3', 7000)).toBe(true)
    const times = revisions.map((r) =>
      r.kind === 'approval-subject' && 'completedAt' in r.subject ? r.subject.completedAt : null
    )
    expect(times).toEqual([5000, 6000])
    const body = u2.elicitation!.body
    const res = revisions[1]!
    if (res.kind === 'approval-subject') {
      const resolution = {
        state: 'resolved' as const,
        selectedOptionId: 'decline',
        resolvedBy: 'u',
        resolvedAt: 1
      }
      expect(resolveUrlApprovalSubject({ item: () => ({ body }) }, res)).toBeNull()
      expect(
        resolveUrlApprovalSubject({ item: () => ({ body: { ...body, resolution } }) }, res)
      ).toBeNull()
    }
  })
})
