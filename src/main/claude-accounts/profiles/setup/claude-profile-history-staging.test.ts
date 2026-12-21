import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createClaudeProfileReport } from '../claude-profile-report'
import { bindClaudeProfileHistoryStaging } from './claude-profile-history-staging'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function stagedHome(): string {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-staging-'))
  const home = join(root, 'acct', 'home')
  mkdirSync(join(home, 'projects.orca-profile-merge', '-repo'), { recursive: true })
  writeFileSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'), 'chat\n')
  return home
}

function bind(home: string, fallback: string, destination: string, platform: NodeJS.Platform) {
  return bindClaudeProfileHistoryStaging({
    profileHome: home,
    fallback,
    destination,
    platform,
    report: createClaudeProfileReport()
  })
}

describe('set-aside history staging', () => {
  it('never brings staging back into another folder whose short tag matches', async () => {
    const home = stagedHome()
    // Distinct folders whose 32-bit tags collide.
    const first = '/tmp/review-history-root/folder-21287'
    const second = '/tmp/review-history-root/folder-111405'
    await bind(home, first, second, 'linux')
    expect(existsSync(join(home, 'projects.orca-profile-merge'))).toBe(false)
    expect(readdirSync(home).some((name) => name.startsWith('projects.'))).toBe(true)

    await bind(home, first, first, 'linux')
    expect(existsSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'))).toBe(true)
  })

  it('brings staging back when Windows names its folder with a device prefix', async () => {
    const home = stagedHome()
    await bind(home, 'C:\\work', 'D:\\other', 'win32')
    expect(existsSync(join(home, 'projects.orca-profile-merge'))).toBe(false)

    await bind(home, 'C:\\work', '\\\\?\\C:\\Work', 'win32')
    expect(existsSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'))).toBe(true)
  })
})
