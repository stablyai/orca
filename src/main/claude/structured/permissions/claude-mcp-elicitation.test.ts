import { describe, expect, it, vi } from 'vitest'
import type { ElicitationRequest } from '@anthropic-ai/claude-agent-sdk'
import { promptAnswerProblemOf } from '#shared/agent-session/failures/agent-session-prompt-answer-problem'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  acpFormElicitationPresentation,
  acpFormShowsEveryField
} from '../../../acp/requests/acp-form-elicitation'
import { grokRequest } from '../../../acp/acp-dialects/grok-requests'
import { claudeElicitationForm } from './claude-mcp-elicitation'
import { ClaudePromptRegistry } from './claude-prompt-registry'
import { claudeLaunchPermissions } from './claude-structured-inbound-control'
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
  it('keeps invalid durations out of MCP replies and accepts a corrected answer', () => {
    const form = claudeElicitationForm({
      serverName: 'calendar',
      message: 'Duration in minutes',
      requestedSchema: {
        type: 'object',
        properties: { duration: { type: 'integer', minimum: 15, maximum: 480 } },
        required: ['duration']
      }
    })!
    const answer = (other: string) =>
      form.reply({ kind: 'answers', answers: [{ questionId: 'q1', optionIds: [], other }] })

    for (const value of ['14', '481', '0x10', '15.5', '15.0000000000000001']) {
      let thrown: unknown
      try {
        answer(value)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toMatchObject({ code: -32602 })
      expect(promptAnswerProblemOf(thrown)).toEqual({ kind: 'invalidValue', field: 'duration' })
    }
    expect(answer('480')).toEqual({ action: 'accept', content: { duration: 480 } })
  })

  it('keeps invalid dates out of MCP replies and leaves blank optional ones out', () => {
    const form = claudeElicitationForm({
      serverName: 'calendar',
      message: 'Schedule an event',
      requestedSchema: {
        type: 'object',
        properties: {
          date: { type: 'string', format: 'date', title: 'Start date' },
          reminder: { type: 'string', format: 'date-time' }
        }
      }
    })!
    const answer = (date: string, reminder: string) =>
      form.reply({
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: [], other: date },
          { questionId: 'q2', optionIds: [], other: reminder }
        ]
      })

    for (const [date, reminder, expectedProblem] of [
      ['2027-02-29', '', { kind: 'invalidDate', field: 'Start date' }],
      ['2028-02-29', '2028-02-29T09:30:00', { kind: 'invalidDateTime', field: 'reminder' }]
    ] as const) {
      let thrown: unknown
      try {
        answer(date, reminder)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toMatchObject({ code: -32602 })
      expect(promptAnswerProblemOf(thrown)).toEqual(expectedProblem)
    }
    expect(answer('2028-02-29', '2028-02-29T09:30:00+08:00')).toEqual({
      action: 'accept',
      content: { date: '2028-02-29', reminder: '2028-02-29T09:30:00+08:00' }
    })
    expect(answer('', '   ')).toEqual({ action: 'accept', content: {} })
  })

  it('asks for a yes or no when an ACP form has no fields', () => {
    const request = (requestedSchema: object) => ({
      mode: 'form',
      message: 'Delete it?',
      requestedSchema
    })
    for (const schema of [{}, { type: 'object', properties: {}, required: [] }]) {
      const params = request(schema)
      const presentation = acpFormElicitationPresentation(params)
      const { body, reply } = presentation
      expect(acpFormShowsEveryField(params, presentation)).toBe(true)
      expect(body).toMatchObject({ kind: 'approval', description: 'Delete it?', personOnly: true })
      expect(reply({ kind: 'option', optionId: 'accept' })).toEqual({
        action: 'accept',
        content: {}
      })
      expect(reply({ kind: 'option', optionId: 'decline' })).toEqual({ action: 'decline' })
      expect(reply(null)).toEqual({ action: 'cancel' })

      const grok = grokRequest('_x.ai/mcp/elicit', { serverName: 'deploy', ...params })!
      expect(grok.body).toMatchObject({
        kind: 'approval',
        description: 'deploy: Delete it?',
        personOnly: true
      })
      expect(grok.reply({ kind: 'option', optionId: 'accept' })).toEqual({
        outcome: 'accept',
        content: {}
      })
      expect(grok.reply({ kind: 'option', optionId: 'decline' })).toEqual({ outcome: 'decline' })
    }
    expect(() =>
      acpFormElicitationPresentation(request({ properties: {}, required: ['token'] }))
    ).toThrow()
  })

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
})
