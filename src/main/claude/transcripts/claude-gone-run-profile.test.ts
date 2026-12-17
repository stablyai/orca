import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { ClaudeProfileEnvironment } from '../../claude-accounts/profiles/routing/claude-profile-environment'
import { installClaudeProfileEnvironment } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  BASE_CLAUDE_ROWS,
  claudeTurn,
  cleanupClaudeAtRestHarnesses,
  readTexts,
  setupClaudeAtRestHarness,
  TEST_NOW,
  TEST_PROVIDER,
  writeClaudeRows
} from './claude-at-rest-history.test-fixture'
import { catchUpClaudeGoneRun } from './claude-gone-run-catch-up'

afterEach(async () => {
  installClaudeProfileEnvironment(undefined)
  await cleanupClaudeAtRestHarnesses()
})

it.each(['login', 'new profile'])(
  'recovers a completed turn from the %s before account load',
  async (source) => {
    const { root, journal, view, logger } = await setupClaudeAtRestHarness({
      writeTranscript: false
    })
    const login = join(root, 'login')
    installClaudeProfileEnvironment(
      new ClaudeProfileEnvironment({ dataRoot: root, env: { CLAUDE_CONFIG_DIR: login } })
    )
    const home = source === 'login' ? login : join(root, 'claude-profiles', 'new', 'home')
    const bucket = join(home, 'projects', '-repo')
    await mkdir(bucket, { recursive: true })
    await writeClaudeRows(join(bucket, `${TEST_PROVIDER}.jsonl`), [
      ...BASE_CLAUDE_ROWS,
      ...claudeTurn('1', 'd0', 5, 'Next', 'Finished')
    ])
    const opts = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    const user = await journal.appendItem(
      { provider: 'claude', sessionId: TEST_PROVIDER, uuid: 'u1' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Next' }] },
      opts
    )
    const turn = await journal.appendItem(
      { provider: 'orca', clientMessageId: 'turn' },
      {
        kind: 'turn',
        turnId: 't1',
        state: 'running',
        startedAt: TEST_NOW + 5000,
        userItemId: user.itemId
      },
      opts
    )

    await catchUpClaudeGoneRun({ record: view, journal, logger })
    expect(readAgentJournalTurn((await journal.reads.item(turn.itemId))?.body)?.state).toBe(
      'completed'
    )
    expect(await readTexts(journal)).toEqual([
      'Initial prompt',
      'Initial reply',
      'Next',
      'Finished'
    ])
  }
)
