import { expect, it } from 'vitest'
import { withClaudeProjectAccount } from './claude-chat-account'

it('changes one project and keeps the choices the host holds for the others', () => {
  // What another window saved after this one last read the settings.
  const host = { 'repo-a': 'personal', 'repo-b': 'business' }

  expect(withClaudeProjectAccount(host, 'repo-c', 'business')).toEqual({
    ...host,
    'repo-c': 'business'
  })
  expect(withClaudeProjectAccount(host, 'repo-a', null)).toEqual({ 'repo-b': 'business' })
  expect(withClaudeProjectAccount(undefined, 'repo-a', 'system')).toEqual({ 'repo-a': 'system' })
})
