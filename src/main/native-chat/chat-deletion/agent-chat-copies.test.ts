import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-observed-config-dirs'
import * as codexHomes from '../../codex/history/cleanup/codex-host-rollout-homes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as CONVERSATION
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { deleteAgentCopies } from './agent-chat-copies'

vi.mock('node:fs/promises', { spy: true })

let rig: QueuedMessageTestRig | undefined
let home = ''
afterEach(async () => {
  installClaudeObservedConfigDirs(undefined)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rig?.dispose()
  void (home && rmSync(home, { recursive: true, force: true }))
})

/** A home of its own with one Claude Code copy of the chat in it. */
async function setUp(codex: Awaited<ReturnType<typeof codexHomes.listHostCodexRolloutHomes>>) {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-copies-')))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'second'))
  expect(homedir()).toBe(home)
  vi.spyOn(codexHomes, 'listHostCodexRolloutHomes').mockResolvedValue(codex)
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const { store } = rig
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime members are read for a Claude chat.
  const runtime = {
    parts: {
      host: { requireStore: () => ({ getSettings: () => ({}), getWorkspaceSession: () => ({}) }) },
      chats: { mayRunInAnotherTerminal: async () => false }
    }
  } as unknown as OrcaRuntimeService
  const first = join(home, '.claude', 'projects', 'scout', `${CONVERSATION}.jsonl`)
  mkdirSync(dirname(first), { recursive: true })
  writeFileSync(first, '{}\n')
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
      agents.map((agent) => ({ agent, id: CONVERSATION }))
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
