import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'
import {
  browserPasswordAgentDialogOptions,
  decideBrowserPasswordAgentUse
} from './browser-password-agent-approval'

const { asked, keysOnly } = vi.hoisted(() => {
  const prompts: AgentSecretPrompt[] = []
  return { asked: prompts, keysOnly: { on: false } }
})

vi.mock('../i18n/main-i18n', () => ({
  translateMain: (key: string, text: string, named?: Record<string, string>) =>
    keysOnly.on
      ? `<${key}>`
      : text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => named?.[name] ?? '')
}))

vi.mock('../agent-secrets/agent-secret-approval', () => ({
  decideAgentSecretUse: async (prompt: AgentSecretPrompt) => {
    asked.push(prompt)
    return { allowed: false, reason: 'declined' }
  }
}))

const use = {
  caller: { kind: 'local-cli' as const },
  agentSessionId: undefined,
  origin: 'https://login.example.test',
  username: 'sam@example.test',
  entryId: 'login-1'
}

beforeEach(() => {
  asked.length = 0
  keysOnly.on = false
})

describe('the saved-password approval prompt', () => {
  it('asks in English by default, naming the caller, site and account', async () => {
    const dialog = browserPasswordAgentDialogOptions(use)
    expect(dialog.buttons).toEqual(['Cancel', 'Allow'])
    expect(dialog.title).toBe('Use a saved password?')
    expect(dialog.message).toBe('Allow sign-in with a saved password?')
    expect(dialog.detail).toBe(
      [
        'Who: An agent using the Orca CLI on this computer',
        'Site: https://login.example.test',
        'Account: sam@example.test',
        '',
        'Orca fills the password into that browser tab. The agent never sees it.'
      ].join('\n')
    )
    expect(browserPasswordAgentDialogOptions({ ...use, username: '' }).detail).toContain(
      'Account: (no username)'
    )

    await decideBrowserPasswordAgentUse(use)
    await decideBrowserPasswordAgentUse({ ...use, username: '' })
    expect(asked.map((prompt) => prompt.touchIdReason)).toEqual([
      'let an agent using the Orca CLI on this computer sign in to https://login.example.test as sam@example.test',
      'let an agent using the Orca CLI on this computer sign in to https://login.example.test as a saved account'
    ])
  })

  it('takes every line from the localization catalog', async () => {
    keysOnly.on = true
    const dialog = browserPasswordAgentDialogOptions(use)
    expect(dialog.buttons).toEqual([
      '<browserPasswords.agentApproval.cancel>',
      '<browserPasswords.agentApproval.allow>'
    ])
    expect(dialog.title).toBe('<browserPasswords.agentApproval.title>')
    expect(dialog.message).toBe('<browserPasswords.agentApproval.message>')
    expect(dialog.detail?.split('\n')).toEqual([
      '<browserPasswords.agentApproval.who>',
      '<browserPasswords.agentApproval.site>',
      '<browserPasswords.agentApproval.account>',
      '',
      '<browserPasswords.agentApproval.agentNeverSees>'
    ])
    expect(browserPasswordAgentDialogOptions({ ...use, username: '' }).detail).toContain(
      '<browserPasswords.agentApproval.noAccount>'
    )

    await decideBrowserPasswordAgentUse(use)
    await decideBrowserPasswordAgentUse({ ...use, username: '' })
    expect(asked.map((prompt) => prompt.touchIdReason)).toEqual([
      '<browserPasswords.agentApproval.touchId>',
      '<browserPasswords.agentApproval.touchIdNoAccount>'
    ])
  })
})
