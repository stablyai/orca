import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  adoptClaudeTranscriptIntoIsolatedAccount,
  finishPendingClaudeTranscriptAdoption
} from './claude-isolated-history-adoption'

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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only historyIsolated is read.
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

it('a launch that already finds the transcript removes the source a failed cleanup left', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-adoption-'))
  const accountHome = join(root, 'claude-profiles', 'a1', 'home')
  const source = join(root, 'default', 'projects', 'bucket', 'sid.jsonl')
  const target = join(accountHome, 'projects', 'bucket', 'sid.jsonl')
  mkdirSync(join(root, 'default', 'projects', 'bucket'), { recursive: true })
  mkdirSync(join(accountHome, 'projects', 'bucket'), { recursive: true })
  writeFileSync(source, 'partial')
  writeFileSync(target, 'published')
  const pending = join(root, 'claude-profiles', 'a1', 'pending-adoption-cleanup')
  mkdirSync(pending)
  writeFileSync(join(pending, 'sid.json'), JSON.stringify([{ source, target }]))

  await finishPendingClaudeTranscriptAdoption({
    providerSessionId: 'sid',
    claudeConfigDir: accountHome
  })

  expect(existsSync(source)).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe('published')
  expect(existsSync(join(pending, 'sid.json'))).toBe(false)
})

it('never deletes the only copy when the account shares its history again before cleanup', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-adoption-'))
  const accountHome = join(root, 'claude-profiles', 'a1', 'home')
  const shared = join(root, 'default', 'projects')
  mkdirSync(join(shared, 'bucket', 'sid'), { recursive: true })
  mkdirSync(accountHome, { recursive: true })
  writeFileSync(join(shared, 'bucket', 'sid.jsonl'), 'only copy')
  symlinkSync(shared, join(accountHome, 'projects'), 'junction')
  const pending = join(root, 'claude-profiles', 'a1', 'pending-adoption-cleanup')
  mkdirSync(pending)
  const moves = ['sid', 'sid.jsonl'].map((name) => ({
    source: join(shared, 'bucket', name),
    target: join(accountHome, 'projects', 'bucket', name)
  }))
  writeFileSync(join(pending, 'sid.json'), JSON.stringify(moves))

  await finishPendingClaudeTranscriptAdoption({
    providerSessionId: 'sid',
    claudeConfigDir: accountHome
  })

  expect(readFileSync(join(shared, 'bucket', 'sid.jsonl'), 'utf8')).toBe('only copy')
  expect(existsSync(join(shared, 'bucket', 'sid'))).toBe(true)
  expect(existsSync(join(pending, 'sid.json'))).toBe(false)
})
