import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { readJsonlCursorBytes, RolloutReadBatch } from './codex-rollout-async-reads'
import { applyJsonlCursorBytes, TRANSCRIPT_READ_MAX_BYTES } from './codex-rollout-jsonl-format'
import { prefetchCodexHookRolloutReads } from './codex-hook-rollout-prefetch'
import { withPrefetchedRolloutReads } from './codex-rollout-prefetch-scope'
import { readApprovalsReviewer, SKIPPED_REVIEWER_RECOVERY } from './codex-subagent-reviewer'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const turnContext = (reviewer: string): string =>
  `${JSON.stringify({ type: 'turn_context', payload: { approvals_reviewer: reviewer } })}\n`

// More than one capped read of output, so a fresh cursor starts past every line written before it.
const LONG_TURN_OUTPUT = `${JSON.stringify({
  type: 'response_item',
  payload: { type: 'message', content: 'x'.repeat(1000) }
})}\n`.repeat(Math.ceil((TRANSCRIPT_READ_MAX_BYTES * 1.5) / 1000))

/** Response lines totalling exactly `bytes`. */
function responseLines(bytes: number): string {
  const line = (length: number): string => {
    const empty = `${JSON.stringify({ type: 'response_item', payload: { content: '' } })}\n`
    return `${JSON.stringify({ type: 'response_item', payload: { content: 'x'.repeat(length - Buffer.byteLength(empty)) } })}\n`
  }
  const lineBytes = 1000
  const count = Math.floor(bytes / lineBytes) - 1
  return `${line(lineBytes).repeat(count)}${line(bytes - count * lineBytes)}`
}

function writeRollout(contents: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'codex-skipped-reviewer-'))
  directories.push(directory)
  const path = join(directory, 'rollout.jsonl')
  writeFileSync(path, contents)
  return path
}

async function permissionRequestState(rollout: string): Promise<string | undefined> {
  const state = createHookListenerState()
  const body = {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    tabId: 'tab-1',
    worktreeId: 'folder-workspace',
    env: 'production',
    version: '1',
    payload: {
      session_id: 'session-1',
      turn_id: 'turn-1',
      hook_event_name: 'PermissionRequest',
      transcript_path: rollout,
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf build' }
    }
  }
  const reads = await prefetchCodexHookRolloutReads(state, body)
  try {
    return withPrefetchedRolloutReads(reads, () =>
      normalizeHookPayload(state, 'codex', body, 'production')
    )?.payload.state
  } finally {
    reads.batch.release()
  }
}

describe('a capped rollout read past the turn_context', () => {
  it('keeps an auto-reviewed approval working', async () => {
    const rollout = writeRollout(`${turnContext('auto_review')}${LONG_TURN_OUTPUT}`)
    expect(await permissionRequestState(rollout)).toBe('working')
  })

  it('recovers a turn_context starting exactly where the read starts', async () => {
    const head = `${JSON.stringify({ type: 'response_item', payload: { type: 'message' } })}\n`
    const reviewer = turnContext('auto_review')
    const tail = responseLines(TRANSCRIPT_READ_MAX_BYTES - Buffer.byteLength(reviewer))
    const rollout = writeRollout(`${head}${reviewer}${tail}`)
    expect(statSync(rollout).size - TRANSCRIPT_READ_MAX_BYTES).toBe(Buffer.byteLength(head))
    expect(await permissionRequestState(rollout)).toBe('working')
  })

  it('takes the newest skipped reviewer', async () => {
    const rollout = writeRollout(
      `${turnContext('auto_review')}${turnContext('user')}${LONG_TURN_OUTPUT}`
    )
    expect(await permissionRequestState(rollout)).toBe('waiting')
  })

  it('recovers nothing the cursor already consumed or the read tail holds', async () => {
    const consumed = turnContext('auto_review')
    const batch = new RolloutReadBatch()
    const readPast = async (path: string, offset: number) => {
      const cursor = { filePath: path, offset, carry: '' }
      const read = await readJsonlCursorBytes(cursor, batch, SKIPPED_REVIEWER_RECOVERY)
      if (read === 'deferred' || read === undefined) {
        throw new Error('a lone batch always reads a regular file')
      }
      expect(read.start).toBeGreaterThan(read.from)
      expect(read.skippedRecord).toBeUndefined()
      const records = applyJsonlCursorBytes(cursor, read)
      expect(cursor.offset).toBe(statSync(path).size)
      return records === 'stale' ? undefined : readApprovalsReviewer(records ?? [])
    }
    const behindCursor = writeRollout(`${consumed}${LONG_TURN_OUTPUT}`)
    expect(await readPast(behindCursor, Buffer.byteLength(consumed))).toBeUndefined()
    const inTail = writeRollout(`${turnContext('user')}${LONG_TURN_OUTPUT}${consumed}`)
    expect(await readPast(inTail, 0)).toBe('auto_review')
    batch.release()
  })
})
