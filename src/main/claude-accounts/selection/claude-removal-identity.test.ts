import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { assertClaudeRemovalEmail } from './claude-removal-identity'

const account: ClaudeManagedAccount = {
  id: 'acct-a',
  email: 'a@example.com',
  managedAuthPath: '',
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
}
const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

it('refuses a confirmed removal when the folder login cannot be read, but not when the folder is gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-removal-'))
  roots.push(root)
  const home = join(root, 'acct-a')
  // A folder where the state file belongs fails the read without proving there is no login.
  mkdirSync(join(home, '.claude.json'), { recursive: true })

  await expect(assertClaudeRemovalEmail('a@example.com', account, home)).rejects.toThrow(
    'Nothing was removed'
  )
  await expect(
    assertClaudeRemovalEmail('a@example.com', account, join(root, 'missing'))
  ).resolves.toBeUndefined()
})

it('refuses the saved email as a fallback while the folder still holds credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-removal-'))
  roots.push(root)
  const home = join(root, 'acct-a')
  mkdirSync(home)
  writeFileSync(join(home, '.credentials.json'), '{}')

  await expect(assertClaudeRemovalEmail('a@example.com', account, home)).rejects.toThrow(
    "doesn't say which login"
  )
})

it('binds a confirmed WSL removal with no saved home to delete nothing', async () => {
  const wslRow = { ...account, managedAuthRuntime: 'wsl' as const, wslDistro: 'Ubuntu' }
  await expect(assertClaudeRemovalEmail('a@example.com', wslRow, '/unused')).resolves.toBeNull()
})
