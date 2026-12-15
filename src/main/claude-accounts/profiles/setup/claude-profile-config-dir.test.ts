import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { describeClaudeProfile } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from './claude-profile-setup'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture() {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-config-dir-')))
  const userHome = join(root, 'home')
  const work = join(userHome, '.claude')
  const personal = join(userHome, '.claude-personal')
  mkdirSync(join(work, 'skills', 'work-skill'), { recursive: true })
  mkdirSync(join(work, 'agents'), { recursive: true })
  mkdirSync(join(work, 'projects', '-repo'), { recursive: true })
  writeFileSync(join(work, 'projects', '-repo', 'chat.jsonl'), 'work chat\n')
  writeFileSync(join(work, 'CLAUDE.md'), 'work memory\n')
  writeFileSync(join(work, 'settings.json'), JSON.stringify({ model: 'work', theme: 'dark' }))
  mkdirSync(join(personal, 'skills', 'personal-skill'), { recursive: true })
  writeFileSync(join(personal, 'settings.json'), JSON.stringify({ model: 'personal' }))
  const dataRoot = join(root, 'data')
  const profile = describeClaudeProfile(dataRoot, 'acct', {
    executionHostId: 'local',
    runtime: 'host'
  })
  const setUp = (accountConfigDir?: string) =>
    provisionClaudeAccountProfile({
      dataRoot,
      profile,
      userHome,
      accountConfigDir,
      installHooks: null
    })
  return { userHome, work, personal, home: profile.home, setUp }
}

describe('Claude account config folder', () => {
  it('re-points a prepared account to the chosen folder and back without moving files', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp()).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('@~/.claude/CLAUDE.md\n')

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(personal, 'skills'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(personal, 'projects'))
    // Nothing from the work folder may follow the account into the personal one.
    expect(existsSync(join(home, 'agents'))).toBe(false)
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({
      model: 'personal'
    })
    expect(readFileSync(join(work, 'projects', '-repo', 'chat.jsonl'), 'utf8')).toBe('work chat\n')
    expect(existsSync(join(personal, 'projects', '-repo'))).toBe(false)

    expect((await setUp()).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(realpathSync(join(home, 'agents'))).toBe(join(work, 'agents'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('@~/.claude/CLAUDE.md\n')
  })

  it('re-points links into a chosen folder that was deleted since', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp(personal)).outcome).toBe('prepared')
    rmSync(personal, { recursive: true, force: true })
    const report = await setUp()
    expect(report.outcome).toBe('prepared')
    expect(report.warnings).toEqual([])
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
  })

  it('refuses a missing chosen folder without creating it or the account folder', async () => {
    const { userHome, home, setUp } = fixture()
    const missing = join(userHome, '.claude-typo')
    const report = await setUp(missing)
    expect(report.outcome).toBe('refused')
    expect(existsSync(missing)).toBe(false)
    expect(existsSync(home)).toBe(false)
  })
})
