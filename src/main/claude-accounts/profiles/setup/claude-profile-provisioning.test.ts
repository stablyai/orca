import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { provisionClaudeProfile } from './claude-profile-provisioning'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-profile-provisioning-'))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

it('never shares settings or login backups, and removes copies earlier setups made', async () => {
  const userHome = join(root, 'user')
  const defaultHome = join(userHome, '.claude')
  const profileHome = join(root, 'profiles', 'a', 'home')
  mkdirSync(defaultHome, { recursive: true })
  mkdirSync(profileHome, { recursive: true })
  const backups = [
    'settings.json.bak',
    'settings copy.json',
    'settings.json.corrupt-1',
    'settings.json.bak-aws-auth',
    'credentials-old.json',
    'mcp.json.backup'
  ]
  for (const name of [...backups, 'keybindings.json', 'settings.local.json']) {
    writeFileSync(join(defaultHome, name), 'old provider key')
  }
  // Left by an earlier Orca that shared them.
  writeFileSync(join(profileHome, 'settings.json.bak'), 'old provider key')
  writeFileSync(join(profileHome, 'settings copy.json'), 'edited in the account')
  // An earlier cleanup stopped after setting this aside and before comparing it.
  writeFileSync(
    join(
      profileHome,
      'settings.json.bak-aws-auth.orca-removing-00000000-0000-0000-0000-000000000000'
    ),
    'edited in the account'
  )
  // Never shared, so an identical copy is the account's own login.
  writeFileSync(join(defaultHome, '.credentials.json'), 'same login')
  writeFileSync(join(profileHome, '.credentials.json'), 'same login')

  await provisionClaudeProfile({ profileHome, userHome, platform: 'linux' })

  expect(backups.filter((name) => existsSync(join(profileHome, name)))).toEqual([
    'settings copy.json',
    'settings.json.bak-aws-auth'
  ])
  expect(existsSync(join(profileHome, '.credentials.json'))).toBe(true)
  expect(existsSync(join(profileHome, 'keybindings.json'))).toBe(true)
  expect(existsSync(join(profileHome, 'settings.local.json'))).toBe(true)
})
