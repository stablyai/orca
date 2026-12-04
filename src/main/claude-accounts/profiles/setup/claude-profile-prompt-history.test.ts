import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createClaudeProfileReport } from '../claude-profile-report'
import { mergeClaudeProfilePromptHistory } from './claude-profile-prompt-history'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

it("leaves an account's history in place when shared history cannot be read", () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-history-'))
  roots.push(root)
  const profile = join(root, 'account')
  const home = join(root, 'default')
  mkdirSync(profile)
  // A shared history.jsonl that is a directory cannot be read as history.
  mkdirSync(join(home, 'history.jsonl'), { recursive: true })
  writeFileSync(join(profile, 'history.jsonl'), '{"display":"private prompt"}\n')

  expect(() =>
    mergeClaudeProfilePromptHistory(profile, home, process.platform, createClaudeProfileReport())
  ).toThrow()

  expect(lstatSync(join(profile, 'history.jsonl')).isFile()).toBe(true)
  expect(readFileSync(join(profile, 'history.jsonl'), 'utf8')).toBe(
    '{"display":"private prompt"}\n'
  )
  expect(readdirSync(profile)).toEqual(['history.jsonl'])
})
