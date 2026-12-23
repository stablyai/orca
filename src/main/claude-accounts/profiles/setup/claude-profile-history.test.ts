import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { shareClaudeProfileHistory } from './claude-profile-history'

describe('shareClaudeProfileHistory', () => {
  let root: string
  let profileHome: string
  let userHome: string
  let homeSessions: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-history-'))
    profileHome = join(root, 'profile')
    userHome = join(root, 'user')
    homeSessions = join(userHome, '.claude', 'sessions')
    mkdirSync(profileHome, { recursive: true })
    mkdirSync(homeSessions, { recursive: true })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps a user-created sessions symlink', async () => {
    const link = join(profileHome, 'sessions')
    // A junction needs no symlink privilege on Windows and is what Orca creates there.
    symlinkSync(homeSessions, link, process.platform === 'win32' ? 'junction' : 'dir')

    await shareClaudeProfileHistory({ profileHome, userHome, platform: process.platform })

    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(realpathSync(link)).toBe(realpathSync(homeSessions))
  })
})
