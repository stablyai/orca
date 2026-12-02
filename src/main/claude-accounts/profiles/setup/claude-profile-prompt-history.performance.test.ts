import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { createClaudeProfileReport } from '../claude-profile-report'
import { mergeClaudeProfilePromptHistory } from './claude-profile-prompt-history'

vi.mock('node:fs', { spy: true })

it.each([1_000, 10_000])('only reads %i shared history rows when a merge is due', (rows) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-history-'))
  const home = join(root, 'home')
  const profile = join(root, 'profile')
  const destination = join(home, 'history.jsonl')
  const merge = () =>
    mergeClaudeProfilePromptHistory(profile, home, process.platform, createClaudeProfileReport())
  const sharedReads = () =>
    vi.mocked(readFileSync).mock.calls.filter(([path]) => path === destination).length

  try {
    mkdirSync(home)
    mkdirSync(profile)
    const contents = Array.from({ length: rows }, (_, i) => `{"prompt":${i}}\n`).join('')
    writeFileSync(destination, contents)
    expect(merge()).toBe('linked')
    vi.mocked(readFileSync).mockClear()

    expect(merge()).toBe('unchanged')
    expect(merge()).toBe('unchanged')
    expect(sharedReads()).toBe(0)

    const pending = '{"prompt":"late"}\n'
    writeFileSync(join(profile, `history.jsonl${MERGE_PENDING_SUFFIX}`), pending)
    expect(merge()).toBe('unchanged')
    expect(sharedReads()).toBe(1)
    expect(readFileSync(destination, 'utf8')).toBe(contents + pending)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
