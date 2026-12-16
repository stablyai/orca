import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  ClaudeSessionContinuationTracker,
  resolvePaneClaudeContinuation
} from './claude-session-continuation'
import type { AgentHookEventPayload } from './listener-event'

it('follows a persisted continuation, rejects a stale pane read, and notices a later turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-continuation-'))
  const id = '10000000-0000-0000-0000-000000000001'
  const nextId = '10000000-0000-0000-0000-000000000002'
  const transcriptPath = join(dir, `${id}.jsonl`)
  const nextPath = join(dir, `${nextId}.jsonl`)
  try {
    await writeFile(
      transcriptPath,
      `${JSON.stringify({ type: 'continued-in', sessionId: id, continuedInSessionId: nextId })}\n`
    )
    await writeFile(nextPath, `${JSON.stringify({ type: 'system', sessionId: nextId })}\n`)
    const tracker = new ClaudeSessionContinuationTracker()
    const session = { key: 'session_id' as const, id, transcriptPath }
    expect((await tracker.resolve(session))?.id).toBe(nextId)
    const row: AgentHookEventPayload = {
      paneKey: 'pane-a',
      providerSession: session,
      connectionId: null,
      payload: { agentType: 'claude', state: 'working', prompt: '' }
    }
    const rows = new Map([['pane-a', row]])
    const pending = resolvePaneClaudeContinuation(tracker, rows, 'pane-a')
    rows.set('pane-a', { ...row, providerSession: { ...session, id: 'replacement' } })
    expect(await pending).toBeNull()
    await appendFile(transcriptPath, '{"type":"user","message":{"content":"keep this session"}}\n')
    expect(await tracker.resolve(session)).toBeNull()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
