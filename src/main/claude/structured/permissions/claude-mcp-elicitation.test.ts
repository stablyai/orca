import { describe, expect, it, vi } from 'vitest'
import type { ElicitationRequest, OnElicitation } from '@anthropic-ai/claude-agent-sdk'
import { claudeElicitationForm } from './claude-mcp-elicitation'
import { ClaudePromptRegistry, type ClaudePendingPrompt } from './claude-prompt-registry'
import { claudeLaunchPermissions } from './claude-structured-inbound-control'
import {
  buildClaudePromptReply,
  claudePromptCancelRoute,
  claudePromptDismissal
} from '../journal/claude-structured-prompt-replies'
import { CLAUDE_AGENT_ENDED_ABORT } from '../../claude-agent-ended-abort'

const FORM: ElicitationRequest = {
  serverName: 'deploy',
  message: 'Where should this deploy go?',
  mode: 'form',
  requestedSchema: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        title: 'Target',
        enum: ['staging', 'production']
      },
      note: { type: 'string', title: 'Note' },
      replicas: { type: 'integer', title: 'Replicas' }
    },
    required: ['target', 'replicas']
  }
}

function launch(readOnly?: 'look-around') {
  const prompts = new ClaudePromptRegistry()
  const emit = vi.fn()
  const { onElicitation } = claudeLaunchPermissions(
    { sessionId: 's1', prompts, emit },
    { options: {}, providerSessionId: 'p1', ...(readOnly ? { readOnly } : {}) }
  ).handlers
  if (!onElicitation) {
    throw new Error('Claude launches always answer MCP requests')
  }
  return {
    prompts,
    emit,
    onElicitation: onElicitation satisfies OnElicitation
  }
}

function shown(prompts: ClaudePromptRegistry, requestId: string): ClaudePendingPrompt {
  const found = prompts.find(requestId)
  if (!found) {
    throw new Error(`no card for ${requestId}`)
  }
  return found.prompt
}

describe('claudeElicitationForm', () => {
  it('draws a form as one question card per field', () => {
    const form = claudeElicitationForm(FORM)
    expect(form?.body.kind).toBe('question')
    const questions = form?.body.kind === 'question' ? (form.body.questions ?? []) : []
    expect(questions.map((question) => question.header)).toEqual(['Target', 'Note', 'Replicas'])
    // Only the optional field can be skipped.
    expect(questions.map((question) => question.skippable === true)).toEqual([false, true, false])
  })

  it('reads the answers back into the form content, numbers as numbers', () => {
    const form = claudeElicitationForm(FORM)!
    const result = form.reply({
      kind: 'answers',
      answers: [
        { questionId: 'q1', optionIds: ['o2'] },
        { questionId: 'q2', optionIds: [] },
        { questionId: 'q3', optionIds: [], other: '3' }
      ]
    })
    expect(result).toEqual({
      action: 'accept',
      content: { target: 'production', replicas: 3 }
    })
    expect(form.reply(null)).toEqual({ action: 'cancel' })
  })

  it('asks for a yes or no when the form has no fields', () => {
    const form = claudeElicitationForm({
      serverName: 'github',
      message: 'Create the issue?',
      title: 'Create issue',
      displayName: 'GitHub'
    })!
    expect(form.body).toMatchObject({
      kind: 'approval',
      title: 'Create issue',
      displayName: 'GitHub',
      description: 'Create the issue?',
      personOnly: true
    })
    expect(form.reply({ kind: 'option', optionId: 'accept' })).toEqual({
      action: 'accept',
      content: {}
    })
    expect(form.reply({ kind: 'option', optionId: 'decline' })).toEqual({
      action: 'decline'
    })
    expect(() => form.reply({ kind: 'option', optionId: 'allow' })).toThrow()
  })

  it('offers a sign-in page for a URL request, only to the person', () => {
    const form = claudeElicitationForm({
      serverName: 'linear',
      message: 'Sign in to Linear',
      mode: 'url',
      url: 'https://linear.app/oauth',
      elicitationId: 'e1'
    })!
    expect(form.body).toMatchObject({
      kind: 'approval',
      personOnly: true,
      subject: { kind: 'url', url: 'https://linear.app/oauth' }
    })
    expect(form.reply({ kind: 'option', optionId: 'open' })).toEqual({
      action: 'accept'
    })
    expect(form.reply({ kind: 'option', optionId: 'decline' })).toEqual({
      action: 'decline'
    })
  })

  it.each([
    [
      'a URL that is not http(s)',
      { mode: 'url', url: 'file:///etc/passwd', elicitationId: 'e1' } as const
    ],
    [
      'a required field the card would cut off',
      {
        requestedSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Array.from({ length: 12 }, (_, index) => [`f${index}`, { type: 'string' }])
          ),
          required: Array.from({ length: 12 }, (_, index) => `f${index}`)
        }
      }
    ],
    [
      // Accepting it would send the server a note in a field the person never saw.
      'an optional field the card would cut off',
      {
        requestedSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Array.from({ length: 5 }, (_, index) => [`f${index}`, { type: 'string' }])
          ),
          required: ['f0', 'f1', 'f2', 'f3']
        }
      }
    ]
  ])('shows no card for %s', (_, request) => {
    expect(claudeElicitationForm({ serverName: 's', message: 'm', ...request })).toBeNull()
  })

  it('shows a form whose extra field is the text box for a choice', () => {
    const form = claudeElicitationForm({
      serverName: 's',
      message: 'm',
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: {
          f0: { type: 'string' },
          f1: { type: 'string' },
          f2: { type: 'string' },
          region: { type: 'string', enum: ['eu-west', 'us-east'] },
          region_other: { type: 'string' }
        },
        required: ['f0', 'f1', 'f2']
      }
    })
    const questions = form?.body.kind === 'question' ? (form.body.questions ?? []) : []
    expect(questions).toHaveLength(4)
  })
})

describe('Claude MCP requests for input', () => {
  it('shows a card and sends the answer back to the MCP server', async () => {
    const { prompts, emit, onElicitation } = launch()
    const result = onElicitation(FORM, {
      signal: new AbortController().signal,
      requestId: 'r1'
    })
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt', sessionId: 's1' }))
    const prompt = shown(prompts, 'r1')
    expect(prompt.kind).toBe('question')
    prompt.settle(
      buildClaudePromptReply(prompt, {
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['o1'] },
          { questionId: 'q2', optionIds: [], other: 'ship it' },
          { questionId: 'q3', optionIds: [], other: '2' }
        ]
      })
    )
    expect(await result).toEqual({
      action: 'accept',
      content: { target: 'staging', note: 'ship it', replicas: 2 }
    })
  })

  it('tells the MCP server the person cancelled when the card is dismissed', async () => {
    const { prompts, onElicitation } = launch()
    const result = onElicitation(FORM, {
      signal: new AbortController().signal,
      requestId: 'r1'
    })
    const prompt = shown(prompts, 'r1')
    prompt.settle(claudePromptDismissal(prompt))
    expect(await result).toEqual({ action: 'cancel' })
  })

  it('declines at once, without a card, where no person can answer', async () => {
    const { emit, onElicitation } = launch('look-around')
    const result = onElicitation(FORM, {
      signal: new AbortController().signal,
      requestId: 'r1'
    })
    expect(await result).toEqual({ action: 'decline' })
    expect(emit).not.toHaveBeenCalled()
  })

  it('closes the card when the agent ends', async () => {
    const { prompts, emit, onElicitation } = launch()
    const aborted = new AbortController()
    const result = onElicitation(FORM, {
      signal: aborted.signal,
      requestId: 'r1'
    })
    aborted.abort(CLAUDE_AGENT_ENDED_ABORT)
    expect(await result).toBeNull()
    expect(prompts.find('r1')).toBeNull()
    expect(emit).toHaveBeenLastCalledWith({
      type: 'prompt-cancelled',
      sessionId: 's1',
      promptKey: 'r1',
      agentEnded: true
    })
  })
})

describe('dismissing a Claude card', () => {
  const route = (prompts: ClaudePromptRegistry) =>
    claudePromptCancelRoute(new Map([['s1', { prompts }]]))

  it('cancels an MCP form without stopping the turn, but stops for a question', () => {
    const { prompts, onElicitation } = launch()
    void onElicitation(FORM, { signal: new AbortController().signal, requestId: 'r1' })
    const form = shown(prompts, 'r1').elicitation
    if (!form) {
      throw new Error('expected an MCP form card')
    }
    const body = form.body
    expect(route(prompts)({ sessionId: 's1', itemId: 'r1', prompt: body })).toEqual({
      kind: 'dismiss'
    })
    // A question card Claude asked itself (AskUserQuestion) still needs Stop.
    expect(route(prompts)({ sessionId: 's1', itemId: 'other', prompt: body })).toEqual({
      kind: 'stop'
    })
  })
})
