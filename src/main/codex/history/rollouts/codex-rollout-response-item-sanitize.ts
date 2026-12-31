import { readFile, stat } from 'node:fs/promises'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { writeFileAtomicallyIfUnchanged } from '../../../filesystem/atomic-file-publication'

const TOOL_OUTPUT_TYPES: ReadonlySet<unknown> = new Set([
  'function_call_output',
  'custom_tool_call_output'
])

/** A tool output answers a call by id. Codex can write untrusted `orca_mail` context as a
 *  standalone `function_call_output` with no `call_id`; strict upstreams reject it on replay. */
export function isOrphanCodexToolOutput(payload: Record<string, unknown>): boolean {
  if (!TOOL_OUTPUT_TYPES.has(payload.type)) {
    return false
  }
  return typeof payload.call_id !== 'string' || payload.call_id.trim() === ''
}

/** Drops orphan tool outputs from rollout JSONL, keeping every other line byte for byte. */
export function stripOrphanCodexToolOutputs(rollout: string): {
  rollout: string
  removed: number
} {
  let removed = 0
  const lines: string[] = []
  for (const line of rollout.split('\n')) {
    const record = parseJsonObject(line)
    const payload = asRecord(record?.payload)
    if (record?.type === 'response_item' && payload && isOrphanCodexToolOutput(payload)) {
      removed += 1
      continue
    }
    lines.push(line)
  }
  return { rollout: lines.join('\n'), removed }
}

/**
 * Rewrites a plain Codex rollout without its orphan tool outputs, atomically and only when the
 * file stayed the same between read and write. Run it while Codex is stopped, because Codex
 * appends its own rollouts; compressed `.zst` rollouts are refused here.
 */
export async function cleanCodexRolloutFile(path: string): Promise<{ removed: number }> {
  if (path.endsWith('.zst')) {
    throw new Error('Codex compressed rollouts are not cleaned; decompress the rollout first')
  }
  const rollout = await readFile(path, 'utf8')
  const cleaned = stripOrphanCodexToolOutputs(rollout)
  if (cleaned.removed === 0) {
    return { removed: 0 }
  }
  const { mode } = await stat(path)
  const published = writeFileAtomicallyIfUnchanged(path, rollout, cleaned.rollout, {
    mode: mode & 0o777
  })
  if (!published) {
    throw new Error(`Codex rollout changed while cleaning: ${path}`)
  }
  return { removed: cleaned.removed }
}
