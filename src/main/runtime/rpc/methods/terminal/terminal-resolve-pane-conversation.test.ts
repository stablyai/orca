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
import { TERMINAL_QUERY_METHODS } from './terminal-query-methods'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const FOREGROUND = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BACKGROUND = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UNRELATED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
let root: string

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-pane-conversation-'))
  await agentHookServer.start({ env: 'production', userDataPath: join(root, 'orca') })
})
afterEach(() => {
  agentHookServer.stop()
  rmSync(root, { recursive: true, force: true })
})

async function paneRuns(conversationId: string): Promise<unknown> {
  const method = TERMINAL_QUERY_METHODS.find(({ name }) => name === 'terminal.resolvePane')
  const runtime = {
    resolveTerminalPane: () => ({ handle: 'term_a' }),
    getAgentStatusRowsForPane: (paneKey: string) =>
      agentHookServer.getStatusRowsForPaneOrHandle(paneKey)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  return method?.handler({ paneKey: PANE, conversationId } as never, { runtime } as never)
}

it('knows the background session a pane was continued in, and no other', async () => {
  const transcript = join(root, `${FOREGROUND}.jsonl`)
  writeFileSync(transcript, '')
  await postHookEvent(
    agentHookServer,
    buildBody({
      session_id: FOREGROUND,
      transcript_path: transcript,
      hook_event_name: 'UserPromptSubmit',
      prompt: 'Continue'
    })
  )
  expect(await paneRuns(BACKGROUND)).toMatchObject({ runsConversation: false })

  writeFileSync(
    join(root, `${BACKGROUND}.jsonl`),
    `${JSON.stringify({ type: 'system', sessionId: BACKGROUND })}\n`
  )
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'continued-in', sessionId: FOREGROUND, continuedInSessionId: BACKGROUND })}\n`
  )
  expect(await paneRuns(BACKGROUND)).toMatchObject({ runsConversation: true })
  expect(await paneRuns(UNRELATED)).toMatchObject({ runsConversation: false })
})
