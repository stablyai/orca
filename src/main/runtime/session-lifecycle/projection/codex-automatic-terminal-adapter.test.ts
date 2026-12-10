import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentTurnFailure } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import { writeSharedSqliteHome } from '../../../codex/history/shared-store/codex-account-sqlite-home-config'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover } from './automatic-pane-move'
import {
  createCodexAutomaticTerminalAdapter,
  type CodexAutomaticTerminalRuntime
} from './codex-automatic-terminal-adapter'

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-goal-home-'))
  dirs.push(dir)
  return dir
}

const CUT = {
  type: 'event_msg',
  payload: {
    type: 'task_complete',
    turn_id: 'cut',
    error: { message: 'Usage limit', codex_error_info: 'usage_limit_exceeded' }
  }
}
/** As Codex 0.172 records a user's `/goal clear` typed in the pane after the cut. */
const USER_CLEARED_GOAL = {
  type: 'response_item',
  payload: {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'User cleared the goal.' }],
    internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.goal'] }
  }
}

function rollout(records: readonly unknown[]): string {
  const file = join(home(), 'rollout.jsonl')
  writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''))
  return file
}

/** Moves usage-limited Codex panes to a home; returns the follow-ups Orca types and home lookups. */
async function moveLimitedPanes(
  failure: AgentTurnFailure,
  launchHome: string | null,
  transcriptPath = rollout([CUT]),
  paneCount = 1
): Promise<{ typed: (string | undefined)[]; homeReads: number }> {
  const panes = Array.from({ length: paneCount }, (_, i): AutomaticSwitchTerminalPane => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mover reads only ptyId here; the restart is faked.
    const pty = { ptyId: `p${i}`, worktreeId: 'wt' } as RuntimePtyWorktreeRecord
    const session = { key: 'session_id' as const, id: `thread-${i}`, transcriptPath }
    return { agent: 'codex', pty, paneKey: `t${i}:l1`, session }
  })
  let homeReads = 0
  const runtime = {
    store: () => ({ getSettings: () => ({}) }),
    getAgentStatusRowsForPane: () => [
      { agentType: 'codex', mainAgent: { state: 'done', outcome: 'failure', failure } }
    ],
    codexLaunchHome: () => {
      homeReads += 1
      return launchHome
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: continuePrompt reads only these three members.
  const rt = runtime as unknown as CodexAutomaticTerminalRuntime
  const codex = createCodexAutomaticTerminalAdapter(rt)
  const typed: (string | undefined)[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, session) => {
      typed.push(session.followupPrompt)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })
  panes.forEach((pane) => mover.noteLimitedPane('codex', pane.paneKey))
  await mover.moveAfterSwitch(
    'codex',
    {
      ...codex,
      resumes: true,
      hostAccount: () => 'acct-b',
      panes: async () => panes,
      paneAccount: () => 'acct-a'
    },
    'acct-a'
  )
  return { typed, homeReads }
}

const followupAfterMove = async (...args: Parameters<typeof moveLimitedPanes>) =>
  (await moveLimitedPanes(...args)).typed[0]

const LIMIT = { error: 'usage_limit_exceeded' }

it('types /goal resume only for a goal the limit stopped, on a home sharing the goal store', async () => {
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  const shared = home()
  await writeSharedSqliteHome(shared, getSystemCodexHomePath())
  expect(await followupAfterMove({ ...LIMIT, goalStopped: true }, shared)).toBe('/goal resume')
  expect(await followupAfterMove({ ...LIMIT, goalStopped: true }, null)).toBe('/goal resume')
  // A private home has no such goal: Codex would answer that none exists.
  expect(await followupAfterMove({ ...LIMIT, goalStopped: true }, home())).toBe(
    NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
  )
  // A turn the user typed, or one that paused or finished its goal, keeps today's message.
  expect(await followupAfterMove(LIMIT, shared)).toBe(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
  // A goal the user cleared or paused in the pane after the cut is never resumed.
  expect(
    await followupAfterMove(
      { ...LIMIT, goalStopped: true },
      shared,
      rollout([CUT, USER_CLEARED_GOAL])
    )
  ).toBe(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
})

it('reads the target home once for every pane moving to the same account', async () => {
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  const moved = await moveLimitedPanes({ ...LIMIT, goalStopped: true }, null, undefined, 10)
  expect(moved.typed).toEqual(Array(10).fill('/goal resume'))
  expect(moved.homeReads).toBe(1)
})

it('reads the target config fresh and stops a move whose goal was paused meanwhile', async () => {
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  const target = home()
  const file = rollout([CUT])
  const pane: AutomaticSwitchTerminalPane = {
    agent: 'codex',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: continuePrompt and the rollout check read only the pane's session.
    pty: { ptyId: 'p1' } as RuntimePtyWorktreeRecord,
    paneKey: 't1:l1',
    session: { key: 'session_id', id: 'thread-1', transcriptPath: file }
  }
  const failure = { ...LIMIT, goalStopped: true }
  const runtime = {
    store: () => ({ getSettings: () => ({}) }),
    getAgentStatusRowsForPane: () => [
      { agentType: 'codex', mainAgent: { state: 'done', outcome: 'failure', failure } }
    ],
    codexLaunchHome: () => target
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these calls read only these three members.
  const rt = runtime as unknown as CodexAutomaticTerminalRuntime
  const codex = createCodexAutomaticTerminalAdapter(rt)
  // A user's own sqlite_home is a private store, not the shared one.
  writeFileSync(join(target, 'config.toml'), 'sqlite_home = "/tmp/private-goals"\n')
  expect(await codex.continuePrompt?.(pane)).toBeUndefined()
  // It outranks CODEX_SQLITE_HOME too.
  vi.stubEnv('CODEX_SQLITE_HOME', '/tmp/common-goals')
  expect(await codex.continuePrompt?.(pane)).toBeUndefined()
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  // The history pass links the home after that first check; the next move sees it.
  writeFileSync(join(target, 'config.toml'), '')
  await writeSharedSqliteHome(target, getSystemCodexHomePath())
  expect(await codex.continuePrompt?.(pane)).toBe('/goal resume')
  // A pause typed while the move prepares fails the stop's last, synchronous check.
  expect(codex.paneStillMovesNow?.(pane)).toBe(true)
  appendFileSync(file, `${JSON.stringify(USER_CLEARED_GOAL)}\n`)
  await vi.waitFor(() => expect(codex.paneStillMovesNow?.(pane)).toBe(false))
})
