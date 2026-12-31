import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import * as sessionList from '../../../ai-vault/listing/cached-session-list'
import * as botHome from '../../../bots/workspaces/bot-home'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { deleteAgentCopies } from './deleted-bot-chat-copies'

const WRITTEN = Date.UTC(2026, 0, 2)

let rig: QueuedMessageTestRig | undefined
afterEach(() => rig?.dispose())

it("deletes a chat's Claude file only when no other chat holds it and nobody wrote it since", async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const { store } = rig
  const view = store.getConversation(SESSION)
  if (!view) {
    throw new Error('The rig has no chat')
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-copies-')))
  const home = join(root, 'bots', 'scout')
  const file = join(root, 'claude', 'projects', 'scout', `${HOST_TEST_THREAD}.jsonl`)
  const own = join(root, 'claude', 'projects', 'scout', 'a-terminal-chat.jsonl')
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))
  vi.spyOn(botHome, 'botHomeFolder').mockReturnValue(home)
  vi.spyOn(botHome, 'botsRootFolder').mockReturnValue(join(root, 'bots'))
  const rows = [file, own].map((filePath) => ({
    agent: 'claude',
    filePath,
    sessionId: filePath === file ? HOST_TEST_THREAD : 'a-terminal-chat'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these row fields are read.
  const listed = { sessions: rows, issues: [] } as unknown as Awaited<
    ReturnType<typeof sessionList.listAiVaultSessions>
  >
  vi.spyOn(sessionList, 'listAiVaultSessions').mockResolvedValue(listed)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime members are read for a Claude chat.
  const runtime = {
    parts: {
      host: { requireStore: () => ({ getWorkspaceSession: () => ({}) }) },
      chats: { mayRunInAnotherTerminal: async () => false }
    }
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its folder is read, by the mocks.
  const bot = { folder: 'scout' } as Bot
  const heldBy = (others: string[]) => ({
    conversationsKeyedBy: (...args: Parameters<typeof store.conversationsKeyedBy>) =>
      store
        .conversationsKeyedBy(...args)
        .flatMap((held) => [held, ...others.map((sessionId) => ({ ...view, sessionId }))])
  })
  const run = (others: string[], endedAt: number) =>
    deleteAgentCopies(runtime, bot, heldBy(others), new Map([[SESSION, endedAt]]), ['claude'])
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    mkdirSync(home, { recursive: true })
    for (const path of [file, own]) {
      writeFileSync(path, `${JSON.stringify({ cwd: home })}\n`)
      utimesSync(path, WRITTEN / 1000, WRITTEN / 1000)
    }
    expect(await run(['another-chat'], WRITTEN + 1000)).toEqual(['claude'])
    expect(existsSync(file)).toBe(true)

    expect(await run([], WRITTEN - 1000)).toEqual(['claude'])
    expect(existsSync(file)).toBe(true)

    expect(await run([], WRITTEN + 1000)).toEqual([])
    expect(existsSync(file)).toBe(false)
    expect(existsSync(own)).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  }
})
