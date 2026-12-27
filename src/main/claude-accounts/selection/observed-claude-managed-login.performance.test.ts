import { expect, it, vi } from 'vitest'
import * as identity from '../../../shared/claude-account-identity'
import { isClaudeFolderLoginForAccount } from './observed-claude-managed-login'

it.each([1, 14, 140])('builds no collision keys for %i unchanged Claude accounts', (size) => {
  const accounts = Array.from({ length: size }, (_, i) => ({
    id: String(i),
    email: `user${i}@example.test`,
    organizationUuid: 'org',
    organizationName: null,
    managedAuthPath: '/home',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const key = vi.spyOn(identity, 'claudeAccountIdentityKey')
  try {
    expect(accounts.every((row) => isClaudeFolderLoginForAccount(accounts, row, row))).toBe(true)
    expect(key).not.toHaveBeenCalled()
  } finally {
    key.mockRestore()
  }
})
