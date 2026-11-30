import { statSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { readCodexLocalHistory } from '../../native-chat/transcript-history/codex/codex-local-history'
import type { CodexSessionHandoverIdentity } from '../protocol/daemon-codex-handover'

export type CodexHandoverTranscriptProof = {
  path: string
  size: number
  mtimeMs: number
  ino: number
}

export function codexHandoverTranscriptUnchanged(proof: CodexHandoverTranscriptProof): boolean {
  try {
    const current = statSync(proof.path)
    return (
      current.size === proof.size && current.mtimeMs === proof.mtimeMs && current.ino === proof.ino
    )
  } catch {
    return false
  }
}

export async function readCodexHandoverTranscript(
  identity: CodexSessionHandoverIdentity,
  signal: AbortSignal
): Promise<CodexHandoverTranscriptProof | 'busy' | 'unknown'> {
  try {
    const [home, path] = await Promise.all([
      realpath(identity.codexHome),
      realpath(identity.transcriptPath)
    ])
    const child = relative(home, path)
    if (!child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) {
      return 'unknown'
    }
    const before = await stat(path)
    if (!before.isFile() || before.size === 0 || before.size > 32 * 1024 * 1024) {
      return 'unknown'
    }
    const file = await open(path, 'r')
    try {
      const tail = Buffer.alloc(1)
      await file.read(tail, 0, 1, before.size - 1)
      if (tail[0] !== 10) {
        return 'unknown'
      }
    } finally {
      await file.close()
    }
    let matched = false
    let turn: string | null = null
    let complete = false
    let invalid = false
    let background = false
    const pendingCalls = new Set<string>()
    await readCodexLocalHistory({
      filePath: path,
      roots: [home],
      visit: () => {},
      visitRecord: ({ record, selected }) => {
        signal.throwIfAborted()
        if (!selected) {
          return
        }
        const payload = asRecord(record?.payload)
        if (!record || !payload) {
          invalid = true
          return
        }
        if (record.type === 'session_meta') {
          if (matched) {
            invalid = true
          }
          if (payload.history_mode === 'paginated' || payload.history_base != null) {
            invalid = true
          }
          matched = payload.id === identity.providerSessionId
          return
        }
        if (record.type === 'event_msg') {
          if (payload.type === 'task_started') {
            if (typeof payload.turn_id !== 'string' || (turn !== null && !complete)) {
              invalid = true
            }
            turn = typeof payload.turn_id === 'string' ? payload.turn_id : null
            complete = false
          } else if (payload.type === 'task_complete') {
            if (turn === null || payload.turn_id !== turn || pendingCalls.size > 0) {
              invalid = true
            }
            complete = true
          } else if (payload.type === 'thread_settings_applied') {
            if (
              payload.thread_id !== identity.providerSessionId ||
              !asRecord(payload.thread_settings)
            ) {
              invalid = true
            }
          } else if (payload.type !== 'token_count') {
            if (complete) {
              complete = false
            }
            if (payload.type === 'turn_aborted' || payload.type === 'thread_rolled_back') {
              invalid = true
            }
          }
        } else if (record.type === 'response_item') {
          if (complete) {
            complete = false
          }
          if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
            if (typeof payload.call_id !== 'string') {
              invalid = true
            } else {
              pendingCalls.add(payload.call_id)
            }
          } else if (
            payload.type === 'function_call_output' ||
            payload.type === 'custom_tool_call_output'
          ) {
            if (typeof payload.call_id !== 'string' || !pendingCalls.delete(payload.call_id)) {
              invalid = true
            }
            if (
              typeof payload.output !== 'string' ||
              /process running|session id|background|approval/i.test(payload.output)
            ) {
              background = true
            }
          }
        } else if (record.type === 'turn_context') {
          complete = false
        } else {
          invalid = true
        }
      }
    })
    signal.throwIfAborted()
    const after = await stat(path)
    if (
      !matched ||
      invalid ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ino !== after.ino
    ) {
      return 'unknown'
    }
    return complete && turn !== null && pendingCalls.size === 0 && !background
      ? { path, size: after.size, mtimeMs: after.mtimeMs, ino: after.ino }
      : 'busy'
  } catch {
    return 'unknown'
  }
}
