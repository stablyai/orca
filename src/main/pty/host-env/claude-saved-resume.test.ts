import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeRow } from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { probeRecentClaudeCliVersion } from '../../claude/cli-capabilities/claude-hook-event-versions'
import { AgentSessionResumeClaims } from '../../runtime/session-lifecycle/projection/agent-session-resume-claims'
import { followMovedClaudeResume } from './claude-saved-resume'
import type { ResumeSpawnArgs } from './saved-resume-admission'

vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => 'claude' }))
vi.mock('../../claude/cli-capabilities/claude-hook-event-versions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeRecentClaudeCliVersion: vi.fn()
}))

const OLD = '10000000-0000-4000-8000-000000000001'
const MOVED = '10000000-0000-4000-8000-000000000002'
const LATEST = '10000000-0000-4000-8000-000000000003'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const OTHER = 'tab-2:22222222-2222-4222-8222-222222222222'

let dir: string
let claims: AgentSessionResumeClaims
beforeEach(async () => {
  claims = new AgentSessionResumeClaims({ reported: () => false, watchExit: () => () => {} })
  dir = await mkdtemp(join(tmpdir(), 'orca-claude-saved-resume-'))
  vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue('2.1.285')
  await moveConversation(OLD, MOVED)
  await moveConversation(MOVED, LATEST)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** What Claude Code writes when `/background` moves a conversation. */
async function moveConversation(from: string, to: string): Promise<void> {
  const turn = (id: string) =>
    JSON.stringify({ type: 'user', sessionId: id, message: { content: 'hi' } })
  const pointer = JSON.stringify({
    type: 'continued-in',
    sessionId: from,
    continuedInSessionId: to
  })
  await writeFile(join(dir, `${from}.jsonl`), `${turn(from)}\n${pointer}\n`)
  await writeFile(join(dir, `${to}.jsonl`), `${turn(to)}\n`)
}

async function restore(
  overrides: Partial<ResumeSpawnArgs> = {},
  { holder = PANE, chatsReadable = true, pane = PANE } = {}
) {
  const args: ResumeSpawnArgs = {
    launchAgent: 'claude',
    resumeOrigin: 'saved',
    command: `claude --resume '${OLD}'`,
    env: { ORCA_SEQUENCED_STARTUP_COMMAND: `claude --resume ${OLD}` },
    resumeProviderSession: {
      key: 'session_id',
      id: OLD,
      transcriptPath: join(dir, `${OLD}.jsonl`)
    },
    ...overrides
  }
  const options = { command: `${args.command} --plugin-dir /p`, env: { ...args.env } }
  const moved = await followMovedClaudeResume(
    {
      parts: {
        host: {
          openAgentSessionRecordStore: async () => {
            if (!chatsReadable) {
              throw new Error('unreadable')
            }
            return {
              listConversations: () => [],
              getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
            }
          }
        },
        agents: { getAgentRowsForProviderSession: () => [makeRow({ paneKey: holder })] },
        chats: { mayRunInAnotherTerminal: async () => false }
      }
    },
    claims,
    args,
    null,
    options,
    pane
  )
  return {
    verdict: moved?.admission.verdict,
    claim: moved?.claim,
    session: args.resumeProviderSession?.id,
    args,
    options
  }
}

it('restores a Claude pane into the session its conversation moved to', async () => {
  const { verdict, session, args, options } = await restore()

  expect([verdict, session]).toEqual(['admitted', LATEST])
  expect(args.command).toBe(`claude --resume '${LATEST}'`)
  expect(options).toEqual({
    command: `claude --resume '${LATEST}' --plugin-dir /p`,
    env: { ORCA_SEQUENCED_STARTUP_COMMAND: `claude --resume ${LATEST}` }
  })
})

it('lets another pane follow a deferred move and guards its retry if the reply is lost', async () => {
  const first = await restore()
  first.claim?.settleFailure(true, new Error('terminal_spawn_deferred:live_cap'))

  const retry = await restore({}, { holder: OTHER, pane: OTHER })
  expect(retry.session).toBe(LATEST)
  retry.claim?.settleFailure(true, new Error('connection lost after dispatch'))
  expect((await restore()).session).toBe(OLD)
})

it('starts a moved conversation once when two panes restore into it together', async () => {
  const restored = await Promise.all([
    restore(),
    restore(
      {
        command: `claude --resume ${MOVED}`,
        resumeProviderSession: {
          key: 'session_id',
          id: MOVED,
          transcriptPath: join(dir, `${MOVED}.jsonl`)
        }
      },
      { pane: OTHER, holder: OTHER }
    )
  ])

  expect(restored.filter(({ session }) => session === LATEST)).toHaveLength(1)
  expect(restored.filter(({ verdict }) => verdict === undefined)).toHaveLength(1)
})

it.each<[string, () => ReturnType<typeof restore>]>([
  ['another pane holds the moved one', () => restore({}, { holder: OTHER })],
  ['a chat may hold the moved one', () => restore({}, { chatsReadable: false })],
  ['the user asked for it', () => restore({ resumeOrigin: undefined })],
  ['it runs over SSH', () => restore({ connectionId: 'ssh-1' })],
  [
    'the launch resumes another session',
    () => restore({ command: `claude --resume ${MOVED} --fork-session`, env: {} })
  ],
  [
    'the CLI refuses a session running in the background',
    () => {
      vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue('2.1.284')
      return restore()
    }
  ],
  [
    'the CLI version is unknown',
    () => {
      vi.mocked(probeRecentClaudeCliVersion).mockResolvedValue(null)
      return restore()
    }
  ]
])('keeps the saved session when %s', async (_name, run) => {
  const { verdict, session, options } = await run()

  expect([verdict, session]).toEqual([undefined, OLD])
  expect(JSON.stringify(options)).not.toContain(LATEST)
})
