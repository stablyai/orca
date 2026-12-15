import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { adoptClaudeTranscriptIntoIsolatedAccount } from './claude-isolated-history-adoption'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('finishes a move whose published subagent folder outlived a failed source removal', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-adoption-'))
  const systemDefault = join(root, 'default')
  const accountHome = join(root, 'claude-profiles', 'a1', 'home')
  const shared = join(systemDefault, 'projects', 'bucket')
  const own = join(accountHome, 'projects', 'bucket')
  mkdirSync(join(shared, 'sid', 'subagents'), { recursive: true })
  writeFileSync(join(shared, 'sid.jsonl'), '{"a":1}\n')
  writeFileSync(join(shared, 'sid', 'subagents', 'agent.jsonl'), 'partial')
  mkdirSync(join(own, 'sid', 'subagents'), { recursive: true })
  writeFileSync(join(own, 'sid', 'subagents', 'agent.jsonl'), 'published')

  const adopted = await adoptClaudeTranscriptIntoIsolatedAccount({
    router: {
      savedAccount: () => ({ historyIsolated: true }) as never,
      accountHome: () => accountHome,
      systemDefaultHome: () => systemDefault
    },
    providerSessionId: 'sid',
    claudeConfigDir: accountHome,
    recordHome: accountHome
  })

  expect(adopted).toBe(true)
  expect(readFileSync(join(own, 'sid', 'subagents', 'agent.jsonl'), 'utf8')).toBe('published')
  expect(readFileSync(join(own, 'sid.jsonl'), 'utf8')).toBe('{"a":1}\n')
  expect(existsSync(join(shared, 'sid'))).toBe(false)
  expect(existsSync(join(shared, 'sid.jsonl'))).toBe(false)
})
