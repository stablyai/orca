import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-observed-config-dirs'
import { createCodexRolloutHistoryReferences } from '../../codex/history/cleanup/codex-rollout-history-references'
import * as codexReferences from '../../codex/history/cleanup/codex-rollout-history-references-client'
import * as codexHomes from '../../codex/history/cleanup/codex-host-rollout-homes'
import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as CONVERSATION
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { deleteAgentCopies } from './agent-chat-copies'
import { deleteBotChats, deleteOwedCopies, keepOwedCopies } from './orca-chat-delete'

vi.mock('node:fs/promises', { spy: true })

let rig: QueuedMessageTestRig | undefined
let home = ''
afterEach(async () => {
  installClaudeObservedConfigDirs(undefined)
  setStructuredAgentSessionHost(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rig?.dispose()
  void (home && rmSync(home, { recursive: true, force: true }))
})

/** A home of its own with one copy of the chat in it, Claude Code's unless told otherwise. */
async function setUp(
  codex: Awaited<ReturnType<typeof codexHomes.listHostCodexRolloutHomes>>,
  agent: 'claude' | 'codex' = 'claude'
) {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-copies-')))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'second'))
  expect(homedir()).toBe(home)
  vi.spyOn(codexHomes, 'listHostCodexRolloutHomes').mockImplementation(async () => ({
    ...codex,
    homes: [...codex.homes, ...(agent === 'codex' ? [join(home, 'codex')] : [])]
  }))
  // The same fork index, without the worker thread only a build has.
  vi.spyOn(codexReferences, 'createCodexRolloutHistoryReferencesClient').mockImplementation(() =>
    Object.assign(createCodexRolloutHistoryReferences(join(home, 'forks.json')), {
      close: async () => {}
    })
  )
  rig = await createQueuedMessageTestRig(agent === 'claude' ? { agent } : {})
  const { store } = rig
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime members are read for a Claude chat.
  const runtime = {
    parts: {
      host: { requireStore: () => ({ getSettings: () => ({}), getWorkspaceSession: () => ({}) }) },
      chats: { mayRunInAnotherTerminal: async () => false }
    }
  } as unknown as OrcaRuntimeService
  const rollout = `rollout-2026-11-01T10-00-00-${CONVERSATION}.jsonl`
  const first =
    agent === 'claude'
      ? join(home, '.claude', 'projects', 'scout', `${CONVERSATION}.jsonl`)
      : join(home, 'codex', 'sessions', '2026', '11', '01', rollout)
  mkdirSync(dirname(first), { recursive: true })
  // A Codex without this folder can't say which chats are open, so none would go.
  mkdirSync(join(home, 'codex', 'thread-writer-locks'), { recursive: true })
  const meta = { id: CONVERSATION, cwd: home, cli_version: '0.172.0', history_mode: 'paginated' }
  writeFileSync(first, `${JSON.stringify({ type: 'session_meta', payload: meta })}\n`)
  const run = (agents: ('claude' | 'codex')[], heldAlsoBy: string[] = []) =>
    deleteAgentCopies(
      runtime,
      {
        conversationsKeyedBy: (...args) =>
          store
            .conversationsKeyedBy(...args)
            .flatMap((chat) => [chat, ...heldAlsoBy.map((sessionId) => ({ ...chat, sessionId }))])
      },
      new Set([SESSION]),
      agents.map((agent) => ({ agent, id: CONVERSATION, deletedAt: Infinity }))
    )
  return { first, run }
}

it("deletes a chat's Claude files from every home, but none that another chat holds or that isn't its own", async () => {
  const { first, run } = await setUp({ homes: [], protectedRoots: [] })
  const second = join(home, 'second', 'projects', 'elsewhere', `${CONVERSATION}.jsonl`)
  const own = join(home, '.claude', 'projects', 'scout', 'a-terminal-chat.jsonl')
  for (const path of [second, own]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '{}\n')
  }

  expect(await run(['claude'], ['another-chat'])).toEqual(['claude'])
  expect([first, second].map(existsSync)).toEqual([true, true])

  expect(await run(['claude'])).toEqual([])
  expect([first, second, own].map(existsSync)).toEqual([false, false, true])

  // Claude Code clears old chats by itself.
  expect(await run(['claude'])).toEqual([])
})

it("deletes the Claude files when Codex's homes can't be read", async () => {
  const { first, run } = await setUp({ homes: [], protectedRoots: [] })
  vi.mocked(codexHomes.listHostCodexRolloutHomes).mockRejectedValue(new Error('EACCES'))

  expect(await run(['claude', 'codex'])).toEqual(['codex'])
  expect(existsSync(first)).toBe(false)
})

/** Orca saw Claude Code use this folder. */
const observe = (configDir: string) =>
  installClaudeObservedConfigDirs(
    new ClaudeObservedConfigDirs(join(home, 'observed.json'), () => ({
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: configDir } }
    }))
  )

it.skipIf(process.platform === 'win32')(
  "says that a chat may be left in a Claude home that can't be opened",
  async () => {
    const { first, run } = await setUp({ homes: [], protectedRoots: [] })
    const locked = join(home, 'locked')
    mkdirSync(join(locked, 'projects'), { recursive: true })
    observe(locked)
    chmodSync(locked, 0o000)
    try {
      expect(await run(['claude'])).toEqual(['claude'])
    } finally {
      chmodSync(locked, 0o700)
    }
    expect(existsSync(first)).toBe(false)
  }
)

it('says that a chat may be left behind a linked projects folder, unless it is read anyway', async () => {
  const { run } = await setUp({ homes: [], protectedRoots: [] })
  const [linked, elsewhere] = [join(home, 'linked'), join(home, 'elsewhere')]
  mkdirSync(linked)
  mkdirSync(elsewhere)
  observe(linked)
  symlinkSync(join(home, '.claude', 'projects'), join(linked, 'projects'), 'junction')
  expect(await run(['claude'])).toEqual([])

  rmSync(join(linked, 'projects'))
  symlinkSync(elsewhere, join(linked, 'projects'), 'junction')
  expect(await run(['claude'])).toEqual(['claude'])
})

it('never reads a Codex import folder inside WSL, and says that a chat may be left there', async () => {
  const inWsl = '\\\\wsl.localhost\\Ubuntu\\home\\scout\\.codex'
  const { run } = await setUp({ homes: [join(tmpdir(), 'no-codex-here')], protectedRoots: [inWsl] })

  expect(await run(['codex'])).toEqual(['codex'])
  const read = vi.mocked(readdir).mock.calls.map(([dir]) => String(dir))
  expect(read.length).toBeGreaterThan(0)
  expect(read.filter((dir) => dir.includes('wsl.localhost'))).toEqual([])
})

/** A bot whose one chat is deleted, with its copy still there. `saved`: bots in the list; `unsaved`: the
 *  list can't be saved; `inUse`: another terminal runs the chat. `deleting`: a quit cut its delete. */
async function botWithDeletedChat(agent?: 'claude' | 'codex', deleting?: Bot['deleting']) {
  const { first } = await setUp({ homes: [], protectedRoots: [] }, agent)
  const current = rig!
  await current.workingSend()
  const bot = makeTestBot({ id: 'old', name: 'Scout', deleting })
  const now = { inUse: false, saved: [bot], unsaved: false }
  const told = vi.fn()
  const store = {
    getSettings: () => ({}),
    getWorkspaceSession: () => ({}),
    getBotsIncludingPending: () => now.saved,
    flushPendingOrThrowAsync: async () => {
      if (now.unsaved) {
        throw new Error('SQLITE_FULL')
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting a chat and its copies reads only these parts.
  const runtime = {
    parts: {
      host: { requireStore: () => store },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: { mayRunInAnotherTerminal: async () => now.inUse, chatTabPeople: () => [] },
      tabClose: { closeChatTabs: async () => ({ hostList: true }) },
      threads: { dropDeletedChats: () => {} },
      events: { mobileNotifications: { reconcileStructuredQuestionAttention: () => {} } },
      orchestration: { getExistingOrchestrationDb: () => null, getOrchestrationDb: () => null },
      bots: { notifyCopiesLeft: told }
    }
  } as unknown as OrcaRuntimeService
  setStructuredAgentSessionHost(current.host)
  await deleteBotChats(runtime, bot, {
    host: current.host,
    chats: [{ root: SESSION, records: [current.store.getRecord(SESSION)!] }]
  })
  const restart = async () => {
    await current.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(current.host)
  }
  const copyIsThere = () => existsSync(first)
  return { first, copyIsThere, runtime, now, told, restart }
}

it.each(['claude', 'codex'] as const)(
  "deletes a deleted bot's %s copies at the next start when Orca closed before it got to them",
  async (agent) => {
    const { first, copyIsThere, runtime, now, restart } = await botWithDeletedChat(agent)
    // A new bot of the same name runs in the same folder, so Claude Code keeps its chats side by side.
    const sameName = join(dirname(first), 'the-new-bots-chat.jsonl')
    writeFileSync(sameName, '{}\n')
    now.saved = [makeTestBot({ id: 'new', name: 'Scout' })]
    await restart()

    await deleteOwedCopies(runtime)
    expect([copyIsThere(), existsSync(sameName)]).toEqual([false, true])
    await restart()
    expect(rig!.store.deletedChats.takeOwing(() => true)).toEqual([])
  }
)

it('touches no copy of a bot that is still there, also not at a later start once it was kept', async () => {
  const { copyIsThere, runtime, now, told, restart } = await botWithDeletedChat()
  await deleteOwedCopies(runtime, 'another')
  await deleteOwedCopies(runtime)
  await restart()
  await deleteOwedCopies(runtime)
  expect(told).not.toHaveBeenCalled()

  await keepOwedCopies(rig!.store, 'old')
  await restart()
  now.saved = []
  await deleteOwedCopies(runtime)
  expect(copyIsThere()).toBe(true)
})

it("touches no copy while its bot's removal can't be saved, and deletes it at the next start", async () => {
  const { copyIsThere, runtime, now, restart } = await botWithDeletedChat()
  Object.assign(now, { saved: [], unsaved: true })
  await expect(deleteOwedCopies(runtime)).rejects.toThrow('SQLITE_FULL')
  expect(copyIsThere()).toBe(true)

  now.unsaved = false
  await restart()
  await deleteOwedCopies(runtime)
  expect(copyIsThere()).toBe(false)
})

it('tries a copy in use once per start, whatever else is deleted meanwhile, and three times in all', async () => {
  const { copyIsThere, runtime, now, told, restart } = await botWithDeletedChat()
  Object.assign(now, { inUse: true, saved: [] })
  for (const only of ['old', 'another', 'old', undefined]) {
    await deleteOwedCopies(runtime, only)
  }
  expect(told.mock.calls).toEqual([['old', ['claude']]])
  await restart()
  await deleteOwedCopies(runtime)
  expect(rig!.store.deletedChats.takeOwing(() => true)).toEqual([])

  await restart()
  now.inUse = false
  await deleteOwedCopies(runtime)
  expect(copyIsThere()).toBe(false)
})

it.each([
  ['claude', 'the chat'],
  ['claude', 'a helper of it'],
  ['codex', 'the chat']
] as const)(
  "leaves a deleted bot's %s copy for good once somebody went on in %s",
  async (agent, where) => {
    const { first, copyIsThere, runtime, now, restart } = await botWithDeletedChat(agent)
    Object.assign(now, { inUse: true, saved: [] })
    await deleteOwedCopies(runtime)

    const helper = join(first.replace(/\.jsonl$/, ''), 'subagents', 'agent-1.jsonl')
    const written = where === 'the chat' ? first : helper
    mkdirSync(dirname(written), { recursive: true })
    writeFileSync(written, 'a newer turn\n', { flag: 'a' })
    const later = new Date('2100-01-01T00:00:00.000Z')
    utimesSync(written, later, later)
    now.inUse = false
    for (let start = 0; start < 3; start++) {
      await restart()
      await deleteOwedCopies(runtime)
    }
    expect([copyIsThere(), existsSync(written)]).toEqual([true, true])
  }
)

it.each([
  ['before its chat was written to', Date.parse('2020-01-01T00:00:00.000Z')],
  ['by an Orca that saved no time', undefined]
])('leaves the copy when the delete is finished late, and was confirmed %s', async (_when, at) => {
  const { copyIsThere, runtime, now } = await botWithDeletedChat('claude', {
    phase: 'finishing',
    chats: [SESSION],
    paused: false,
    at
  })
  now.saved = []
  await deleteOwedCopies(runtime)
  expect(copyIsThere()).toBe(true)
})
