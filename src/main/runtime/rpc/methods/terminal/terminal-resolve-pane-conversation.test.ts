import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  PANE,
  postHookEvent
} from '../../../../agent-hooks/server/testing/server.test-fixtures'
import { readHostAgentProcess } from '../../../../agent-hooks/server/exits/windows-hook-agent-process'
import { TERMINAL_QUERY_METHODS } from './terminal-query-methods'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const FOREGROUND = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BACKGROUND = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UNRELATED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
let root: string
let foreground: ChildProcess

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-pane-conversation-'))
  await startServer()
  foreground = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore']
  })
  await once(foreground, 'spawn')
})
afterEach(async () => {
  agentHookServer.stop()
  await endForeground()
  rmSync(root, { recursive: true, force: true })
})

function startServer(): Promise<void> {
  return agentHookServer.start({ env: 'production', userDataPath: join(root, 'orca') })
}

async function endForeground(): Promise<void> {
  if (foreground.exitCode === null && foreground.signalCode === null) {
    const exited = once(foreground, 'exit')
    foreground.kill()
    await exited
  }
}

async function cameFromPane(conversationId: string): Promise<unknown> {
  const method = TERMINAL_QUERY_METHODS.find(({ name }) => name === 'terminal.resolvePane')
  const runtime = {
    parts: { queries: { resolveTerminalPane: () => ({ handle: 'term_a' }) } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  return method?.handler({ paneKey: PANE, conversationId } as never, { runtime } as never)
}

async function postForegroundHook(event: Record<string, unknown>): Promise<void> {
  const pid = foreground.pid ?? 0
  const seen = await readHostAgentProcess(pid)
  const startTime = seen.verdict === 'live' ? seen.startTime : ''
  await postHookEvent(
    agentHookServer,
    buildBody(
      { session_id: FOREGROUND, transcript_path: join(root, `${FOREGROUND}.jsonl`), ...event },
      { agentProcess: JSON.stringify({ pid, platform: process.platform, startTime }) }
    )
  )
}

async function startTurn(): Promise<void> {
  writeFileSync(join(root, `${FOREGROUND}.jsonl`), '')
  await postForegroundHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Continue' })
}

function sendToBackground(): void {
  writeFileSync(
    join(root, `${BACKGROUND}.jsonl`),
    `${JSON.stringify({ type: 'system', sessionId: BACKGROUND })}\n`
  )
  writeFileSync(
    join(root, `${FOREGROUND}.jsonl`),
    `${JSON.stringify({ type: 'continued-in', sessionId: FOREGROUND, continuedInSessionId: BACKGROUND })}\n`
  )
}

async function expectOnlyOwnBackgroundSession(): Promise<void> {
  // Claude runs commands in parallel, and again later.
  for (let round = 0; round < 2; round++) {
    const own = await Promise.all([cameFromPane(BACKGROUND), cameFromPane(BACKGROUND)])
    expect(own).toMatchObject([
      { conversationCameFromPane: true },
      { conversationCameFromPane: true }
    ])
    expect(await cameFromPane(UNRELATED)).toMatchObject({ conversationCameFromPane: false })
  }
}

it.each([undefined, 'other'])(
  'knows the session a pane sent to the background once its own Claude is gone (SessionEnd: %s)',
  async (reason) => {
    await startTurn()
    expect(await cameFromPane(BACKGROUND)).toMatchObject({ conversationCameFromPane: false })
    sendToBackground()
    if (reason) {
      await postForegroundHook({ hook_event_name: 'SessionEnd', reason })
    }
    await endForeground()
    // Without a SessionEnd the first check follows the session and only the next retires the row.
    await agentHookServer.checkAgentPresence(PANE)
    await agentHookServer.checkAgentPresence(PANE)
    expect(agentHookServer.getStatusRowsForPaneOrHandle(PANE)).toMatchObject([
      { providerSessionOnly: true }
    ])
    await expectOnlyOwnBackgroundSession()
  }
)

it('knows it after Orca restarted during the turn', async () => {
  await startTurn()
  sendToBackground()
  agentHookServer.stop()
  await startServer()
  expect(agentHookServer.getStatusRowsForPaneOrHandle(PANE)).toMatchObject([
    { restoredUnconfirmed: true, providerSession: { id: FOREGROUND } }
  ])
  await expectOnlyOwnBackgroundSession()
})
