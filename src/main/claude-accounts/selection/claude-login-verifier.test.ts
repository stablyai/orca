import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccountSummary } from '../../../shared/agent-accounts/managed-account-types'
import { ClaudeLoginVerifier } from './claude-login-verifier'

vi.mock('../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({})
}))

const roots: string[] = []
afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function account(claudeAiOauth: Record<string, unknown>): ClaudeManagedAccountSummary {
  const home = mkdtempSync(join(tmpdir(), 'claude-login-verifier-'))
  roots.push(home)
  writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth }))
  return {
    id: 'a',
    email: 'a@example.test',
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    home,
    needsSignIn: true
  }
}

// A working account must never ask to sign in again; only an expired login with nothing to renew it may.
it('keeps the sign-in prompt only for a login that is expired with no refresh token', async () => {
  const verifier = new ClaudeLoginVerifier()
  const renewable = account({ accessToken: 't', refreshToken: 'r', expiresAt: 1 })
  const live = account({ accessToken: 't', expiresAt: 4_102_444_800_000 })
  const dead = account({ accessToken: 't', expiresAt: 1 })
  expect(await verifier.mustSignIn(renewable)).toBe(false)
  expect(await verifier.mustSignIn(live)).toBe(false)
  expect(await verifier.mustSignIn(dead)).toBe(true)
})
