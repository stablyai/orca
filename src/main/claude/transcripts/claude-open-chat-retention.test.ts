import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { keepOpenClaudeConversations } from './claude-open-chat-retention'

const DAY = 86_400_000
const NOW = Date.parse('2030-06-01T00:00:00Z')

let root: string
let home: string
let folder: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-retention-'))
  home = join(root, '.claude')
  folder = join(home, 'projects', '-work-app')
  await mkdir(folder, { recursive: true })
  vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(root, 'managed-settings.json'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function conversation(name: string, ageDays: number): Promise<void> {
  const path = join(folder, `${name}.jsonl`)
  await writeFile(path, '{}\n')
  await utimes(path, new Date(NOW - ageDays * DAY), new Date(NOW - ageDays * DAY))
}

async function ageOf(name: string): Promise<number> {
  return (NOW - (await stat(join(folder, `${name}.jsonl`))).mtimeMs) / DAY
}

/** Every chat is saved; only the listed ones are open. */
function chats(open: { visible: string[]; background: string[] }) {
  const record = (sessionId: string): AgentSessionRecord => {
    const base = agentSessionRecordFixture()
    const [link] = base.providerHandleChain
    return {
      ...base,
      sessionId,
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home },
      providerHandleChain: [{ ...link!, handle: claudeProviderHandle(sessionId, null) }]
    }
  }
  return {
    listVisibleSessionIds: () => open.visible,
    listBackgroundSessionIds: () => open.background,
    getRecord: record
  }
}

it("keeps open chats' conversations from Claude's cleanup, and older than ones in recent use", async () => {
  await conversation('tab', 31)
  await conversation('bot-home', 21)
  await conversation('used-lately', 19)
  await conversation('closed', 31)

  await keepOpenClaudeConversations(
    chats({ visible: ['tab', 'used-lately'], background: ['bot-home'] }),
    NOW
  )

  expect(await ageOf('tab')).toBe(15)
  expect(await ageOf('bot-home')).toBe(15)
  expect(await ageOf('used-lately')).toBe(19)
  expect(await ageOf('closed')).toBe(31)
})

it("follows the user's own period, and leaves an administrator's alone", async () => {
  const open = chats({ visible: ['tab'], background: [] })
  await writeFile(join(home, 'settings.json'), '{"cleanupPeriodDays":6}')
  await conversation('tab', 5)
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('tab')).toBe(3)

  await writeFile(join(root, 'managed-settings.json'), '{"cleanupPeriodDays":6}')
  await conversation('tab', 5)
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('tab')).toBe(5)
})

it('does not extend retention when a managed drop-in sets the period or cannot be read', async () => {
  const open = chats({ visible: [], background: ['bot-home'] })
  const dir = join(root, 'managed-settings.d')
  await mkdir(dir)
  await writeFile(join(dir, '10-unrelated.json'), '{}')
  await writeFile(join(dir, '.disabled.json'), '{"cleanupPeriodDays":25}')
  await conversation('bot-home', 31)
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('bot-home')).toBe(15)

  const policy = join(dir, '20-retention.json')
  await writeFile(policy, '{"cleanupPeriodDays":25}')
  await conversation('bot-home', 31)
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('bot-home')).toBe(31)

  await writeFile(policy, '{')
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('bot-home')).toBe(31)
})
