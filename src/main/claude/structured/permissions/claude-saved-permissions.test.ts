import { describe, expect, it } from 'vitest'
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { ClaudePromptRegistry, type ClaudePendingPrompt } from './claude-prompt-registry'
import { claudeSavedPermissionSummary } from './claude-saved-permissions'
import { claudeApprovalItem } from '../journal/claude-structured-prompt-items'
import { buildClaudePromptReply } from '../journal/claude-structured-prompt-replies'
import { workerApprovalOption } from '../../../runtime/orchestration/workers/approvals/worker-approval'

const NPM_TEST_RULE: PermissionUpdate = {
  type: 'addRules',
  rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
  behavior: 'allow',
  destination: 'localSettings'
}

const EDITS_THIS_SESSION: PermissionUpdate = {
  type: 'setMode',
  mode: 'acceptEdits',
  destination: 'session'
}

function bashPrompt(suggestions: PermissionUpdate[]): ClaudePendingPrompt {
  const prompt = new ClaudePromptRegistry().register({
    requestId: 'r1',
    toolName: 'Bash',
    toolUseId: 't1',
    input: { command: 'npm test' },
    suggestions,
    settle: () => {}
  })
  if (!prompt) {
    throw new Error('expected a Claude approval prompt')
  }
  return prompt
}

describe('claudeSavedPermissionSummary', () => {
  it('names each rule, the file Claude saves it to, and what changes for this session only', () => {
    expect(
      claudeSavedPermissionSummary([
        NPM_TEST_RULE,
        {
          type: 'addDirectories',
          directories: ['/tmp/out'],
          destination: 'userSettings'
        },
        EDITS_THIS_SESSION
      ])
    ).toBe(
      'Saves allow Bash(npm test:*) to .claude/settings.local.json\n' +
        'Saves access to /tmp/out to your Claude user settings\n' +
        'Also for this session: acceptEdits mode'
    )
  })

  it('is null when nothing would outlive the session', () => {
    expect(claudeSavedPermissionSummary([EDITS_THIS_SESSION])).toBeNull()
    expect(claudeSavedPermissionSummary([])).toBeNull()
  })

  it('is null when the card would cut off where the rule is saved', () => {
    const longRule: PermissionUpdate = {
      ...NPM_TEST_RULE,
      rules: [{ toolName: 'Bash', ruleContent: 'x'.repeat(1100) }]
    }
    expect(claudeSavedPermissionSummary([longRule])).toBeNull()
    const { options } = claudeApprovalItem(bashPrompt([longRule]))
    expect(options.map((option) => option.id)).toEqual(['allow', 'allowForSession', 'deny'])
  })
})

describe('Claude approval cards: Always allow', () => {
  it('offers Always allow, with what it saves, when Claude suggests a rule to save', () => {
    const { options } = claudeApprovalItem(bashPrompt([NPM_TEST_RULE]))
    expect(options.map((option) => option.id)).toEqual([
      'allow',
      'allowForSession',
      'allowAlways',
      'deny'
    ])
    expect(options[2]).toEqual({
      id: 'allowAlways',
      label: 'Always allow',
      intent: 'allow_always',
      description: 'Saves allow Bash(npm test:*) to .claude/settings.local.json'
    })
  })

  it('offers no Always allow when there is nothing to save', () => {
    const { options } = claudeApprovalItem(bashPrompt([EDITS_THIS_SESSION]))
    expect(options.map((option) => option.id)).toEqual(['allow', 'allowForSession', 'deny'])
  })

  it('hands Claude its suggestions unchanged, so it writes them to their settings file', () => {
    const prompt = bashPrompt([NPM_TEST_RULE, EDITS_THIS_SESSION])
    expect(buildClaudePromptReply(prompt, { kind: 'option', optionId: 'allowAlways' })).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm test' },
      updatedPermissions: [NPM_TEST_RULE, EDITS_THIS_SESSION],
      toolUseID: 't1'
    })
  })

  it('keeps Allow for this session to the session', () => {
    const prompt = bashPrompt([NPM_TEST_RULE])
    expect(
      buildClaudePromptReply(prompt, { kind: 'option', optionId: 'allowForSession' })
    ).toMatchObject({ updatedPermissions: [{ ...NPM_TEST_RULE, destination: 'session' }] })
  })

  it('refuses Always allow on a card that never offered it', () => {
    const prompt = bashPrompt([EDITS_THIS_SESSION])
    expect(() =>
      buildClaudePromptReply(prompt, { kind: 'option', optionId: 'allowAlways' })
    ).toThrow('has no rule to save')
  })

  it('never lets an agent answering for a worker save a rule', () => {
    const { options } = claudeApprovalItem(bashPrompt([NPM_TEST_RULE]))
    expect(workerApprovalOption(options, 'allow')?.id).toBe('allow')
  })
})
