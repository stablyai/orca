import { mkdir, mkdtemp, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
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

async function conversation(name: string, ageDays: number, entrypoint = 'cli'): Promise<void> {
  const path = join(folder, `${name}.jsonl`)
  await writeFile(path, `${JSON.stringify({ type: 'user', entrypoint })}\n`)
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
  await conversation('used-lately', 14)
  await conversation('closed', 31)

  await keepOpenClaudeConversations(
    chats({ visible: ['tab', 'used-lately'], background: ['bot-home'] }),
    NOW
  )

  expect(await ageOf('tab')).toBeCloseTo(15)
  expect(await ageOf('bot-home')).toBeCloseTo(15)
  expect(await ageOf('used-lately')).toBe(14)
  expect(await ageOf('closed')).toBe(31)
})

it('changes no dates when the user or an administrator set a period, or may have', async () => {
  const open = chats({ visible: ['tab'], background: [] })
  const period = '{"cleanupPeriodDays":30}'
  // Another account's config folder that links to the same conversations.
  const account = join(root, 'account')
  await mkdir(account)
  await symlink(join(home, 'projects'), join(account, 'projects'), 'junction')
  vi.stubEnv('CLAUDE_CONFIG_DIR', account)
  await mkdir(join(root, 'managed-settings.d'))
  for (const [file, json] of [
    [join(home, 'settings.json'), period],
    [join(home, 'settings.json'), '{'],
    [join(home, 'settings.local.json'), period],
    [join(account, 'settings.json'), period],
    [join(home, 'remote-settings.json'), `{"settings":${period}}`],
    [join(root, 'managed-settings.json'), period],
    [join(root, 'managed-settings.json'), '{"policyHelper":{"path":"/opt/policy"}}'],
    [join(root, 'managed-settings.d', '10.json'), period],
    [join(root, 'managed-settings.d', '10.json'), '{']
  ] as const) {
    await writeFile(file, json)
    await conversation('tab', 31)
    await keepOpenClaudeConversations(open, NOW)
    expect(await ageOf('tab'), `${file} ${json}`).toBe(31)
    await rm(file)
  }
  await keepOpenClaudeConversations(open, NOW)
  expect(await ageOf('tab')).toBe(15)
})

it('leaves a project folder that links outside the projects folder alone', async () => {
  await conversation('tab', 31)
  const outside = join(root, 'outside')
  await rename(folder, outside)
  await symlink(outside, folder, 'junction')
  await keepOpenClaudeConversations(chats({ visible: ['tab'], background: [] }), NOW)
  expect(await ageOf('tab')).toBe(31)
})

it('keeps the newest conversation the newest while it is within two thirds of the period', async () => {
  await conversation('terminal', 17)
  await conversation('tab', 25)
  await conversation('bot-home', 28)
  await keepOpenClaudeConversations(chats({ visible: ['bot-home', 'tab'], background: [] }), NOW)

  expect(await ageOf('terminal')).toBe(17)
  expect(await ageOf('tab')).toBeGreaterThan(17)
  expect(await ageOf('bot-home')).toBeGreaterThan(await ageOf('tab'))
  expect(await ageOf('bot-home')).toBeLessThan(18)
})

it('keeps the conversation `claude --continue` opens ahead of open chats after weeks away', async () => {
  await conversation('script', 5, 'sdk-cli')
  await conversation('terminal', 21)
  await conversation('older-terminal', 22)
  await conversation('tab', 25)
  await keepOpenClaudeConversations(chats({ visible: ['tab'], background: [] }), NOW)

  expect(await ageOf('terminal')).toBe(15)
  expect(await ageOf('tab')).toBeGreaterThan(15)
  expect(await ageOf('tab')).toBeLessThan(16)
  expect(await ageOf('script')).toBe(5)
  expect(await ageOf('older-terminal')).toBe(22)
})
