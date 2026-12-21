import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

it.each(['codex', 'qoder'] as const)(
  'keeps a completed %s turn eligible for Activity across a spooled resume',
  async (source) => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-activity-restart-'))
    const sessionId = '11111111-1111-4111-8111-111111111112'
    const before = new AgentHookServer()
    const after = new AgentHookServer()
    try {
      await before.start({ userDataPath, env: 'production' })
      for (const hook of [
        { hook_event_name: 'UserPromptSubmit', prompt: 'Review changes' },
        { hook_event_name: 'Stop', last_assistant_message: 'Reviewed' }
      ]) {
        await postHookEvent(
          before,
          buildBody({ ...hook, session_id: sessionId }),
          `/hook/${source}`
        )
      }
      const [completed] = before.getStatusSnapshot()
      expect(completed).toMatchObject({ state: 'done', prompt: 'Review changes' })
      before.flushStatusPersistSync()
      before.stop()

      const spool = join(userDataPath, 'agent-hooks', 'spool')
      mkdirSync(spool, { recursive: true })
      const event = buildBody({
        hook_event_name: 'SessionStart',
        session_id: sessionId,
        source: 'resume'
      })
      const record = { ...event, source, receivedAt: completed.receivedAt + 1 }
      writeFileSync(join(spool, 'pane-agent.jsonl'), `${JSON.stringify(record)}\n`)
      await after.start({ userDataPath, env: 'production' })

      const [restored] = after.getStatusSnapshot()
      expect(restored).toMatchObject({
        state: 'done',
        prompt: 'Review changes',
        stateStartedAt: completed.stateStartedAt,
        receivedAt: completed.receivedAt
      })
      expect(restored.sessionBoundary).not.toBe(true)
    } finally {
      before.stop()
      after.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  }
)
