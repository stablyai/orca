import { describe, expect, it } from 'vitest'
import { optionForDecision, readPushPrompt } from './prompt-action-choice'

const allow = { optionId: 'allow_once', label: 'Allow once', role: 'approve' }
const always = { optionId: 'allow_always', label: 'Always allow', role: 'approve-always' }
const deny = { optionId: 'reject_once', label: 'Deny', role: 'deny' }

describe('readPushPrompt', () => {
  it('reads the JSON string FCM delivers', () => {
    const prompt = readPushPrompt(
      JSON.stringify({ promptId: 'chat:a:b:1', options: [allow, deny] })
    )
    expect(prompt?.promptId).toBe('chat:a:b:1')
    expect(prompt?.options).toHaveLength(2)
  })

  it('reads the object APNs delivers', () => {
    expect(readPushPrompt({ promptId: 'p', options: [allow] })?.options[0].optionId).toBe(
      'allow_once'
    )
  })

  it.each([
    ['bad json', '{nope'],
    ['no options', { promptId: 'p', options: [] }],
    ['unknown role', { promptId: 'p', options: [{ ...allow, role: 'yolo' }] }],
    ['one bad option', { promptId: 'p', options: [allow, { optionId: 'x' }] }],
    ['empty id', { promptId: '', options: [allow] }]
  ])('rejects %s', (_name, value) => {
    expect(readPushPrompt(value)).toBeNull()
  })
})

describe('optionForDecision', () => {
  it('maps Allow and Deny to the single approve and deny options', () => {
    const prompt = { promptId: 'p', options: [allow, always, deny] }
    expect(optionForDecision(prompt, 'allow')?.optionId).toBe('allow_once')
    expect(optionForDecision(prompt, 'deny')?.optionId).toBe('reject_once')
  })

  it('never turns Allow into approve-always', () => {
    expect(optionForDecision({ promptId: 'p', options: [always, deny] }, 'allow')).toBeNull()
  })

  it('refuses a menu with two approve options', () => {
    const second = { ...allow, optionId: 'allow_other' }
    expect(optionForDecision({ promptId: 'p', options: [allow, second, deny] }, 'allow')).toBeNull()
  })

  it('refuses Deny when no deny option exists', () => {
    expect(optionForDecision({ promptId: 'p', options: [allow] }, 'deny')).toBeNull()
  })
})
