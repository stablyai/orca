import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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

let rig: QueuedMessageTestRig | undefined
let home = ''
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rig?.dispose()
  void (home && rmSync(home, { recursive: true, force: true }))
})

it("deletes a chat's Claude files from every home, but none that another chat holds or that isn't its own", async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-copies-')))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'second'))
  expect(homedir()).toBe(home)
  vi.spyOn(codexHomes, 'listHostCodexRolloutHomes').mockResolvedValue({
    homes: [],
    protectedRoots: []
  })
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const { store } = rig
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime members are read for a Claude chat.
  const runtime = {
    parts: {
      host: { requireStore: () => ({ getSettings: () => ({}), getWorkspaceSession: () => ({}) }) },
      chats: { mayRunInAnotherTerminal: async () => false }
    }
  } as unknown as OrcaRuntimeService
  const [first, second, own] = [
    join(home, '.claude', 'projects', 'scout', `${CONVERSATION}.jsonl`),
    join(home, 'second', 'projects', 'elsewhere', `${CONVERSATION}.jsonl`),
    join(home, '.claude', 'projects', 'scout', 'a-terminal-chat.jsonl')
  ]
  for (const path of [first, second, own]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '{}\n')
  }
  const run = (heldAlsoBy: string[]) =>
    deleteAgentCopies(
      runtime,
      {
        conversationsKeyedBy: (...args) =>
          store
            .conversationsKeyedBy(...args)
            .flatMap((chat) => [chat, ...heldAlsoBy.map((sessionId) => ({ ...chat, sessionId }))])
      },
      new Set([SESSION]),
      [{ agent: 'claude', id: CONVERSATION }]
    )

  expect(await run(['another-chat'])).toEqual(['claude'])
  expect([first, second].map(existsSync)).toEqual([true, true])

  expect(await run([])).toEqual([])
  expect([first, second, own].map(existsSync)).toEqual([false, false, true])

  // Expected, but not there: never called deleted.
  expect(await run([])).toEqual(['claude'])
})
