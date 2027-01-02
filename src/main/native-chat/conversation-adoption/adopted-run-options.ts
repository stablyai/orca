import { createReadStream } from 'node:fs'
import { scanFileRegionsBackwardAsync } from '#shared/agent-hook-listener/reverse-file-region-scan'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  accessRank,
  isAgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-values'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { reportedCodexPermissionMode } from '../../codex/structured/threads/codex-structured-thread-open'
import { decodeTranscriptStream } from '../transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../transcript-streaming/transcript-zstd-decompression'

// Read back only as far as the last main turn, which one large tool result can push far up.
const SCAN = { chunkBytes: 1024 * 1024, maxScanBytes: 256 * 1024 * 1024 }

const CLAUDE_MODES: Record<string, AgentChatPermissionMode> = {
  acceptEdits: 'accept-edits',
  auto: 'auto',
  bypassPermissions: 'full-access'
}

type RunOptions = { model?: string; effort?: string; permissionMode?: AgentChatPermissionMode }

function claudeRunOptions(record: Record<string, unknown>): RunOptions {
  // A subagent runs with its own model and access.
  if (record.isSidechain === true) {
    return {}
  }
  const mode = extractString(record.permissionMode)
  const model = record.type === 'assistant' ? extractString(asRecord(record.message)?.model) : null
  return {
    // A mode without a match here (plan, a newer one) asks rather than guesses.
    ...(mode ? { permissionMode: CLAUDE_MODES[mode] ?? 'ask' } : {}),
    // A line Claude Code wrote itself names no model.
    ...(model && !model.startsWith('<') ? { model, ...effortOf(record) } : {})
  }
}

function codexRunOptions(record: Record<string, unknown>): RunOptions {
  const turn = record.type === 'turn_context' ? asRecord(record.payload) : null
  if (!turn) {
    return {}
  }
  const model = extractString(turn.model)
  const mode = reportedCodexPermissionMode({ ...turn, sandbox: turn.sandbox_policy })
  return {
    ...(model ? { model, ...effortOf(turn) } : {}),
    // A policy between the modes has no equal here, so its chat asks.
    permissionMode: mode === 'auto' || mode === 'full-access' ? mode : 'ask'
  }
}

function effortOf(record: Record<string, unknown>): Pick<RunOptions, 'effort'> {
  const effort = extractString(record.effort)
  return effort ? { effort } : {}
}

function mergeRunOptions(older: RunOptions, newer: RunOptions): RunOptions {
  const permissionMode = newer.permissionMode ?? older.permissionMode
  const selected = newer.model ? newer : older
  return {
    ...(selected.model
      ? { model: selected.model, ...(selected.effort ? { effort: selected.effort } : {}) }
      : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

async function lastRunOptions(
  transcriptPath: string,
  read: (record: Record<string, unknown>) => RunOptions
): Promise<RunOptions> {
  const readLine = (line: string): RunOptions => {
    const record = parseJsonObject(line)
    return record ? read(record) : {}
  }
  let last: RunOptions = {}
  if (isZstdTranscriptPath(transcriptPath)) {
    const stream = zstdTranscriptStream(createReadStream(transcriptPath))
    await decodeTranscriptStream(
      stream,
      transcriptPath,
      0,
      (line) => {
        last = mergeRunOptions(last, readLine(line))
        return null
      },
      false
    ).catch(() => {
      last = {}
    })
    return last
  }
  await scanFileRegionsBackwardAsync(transcriptPath, SCAN, (region) => {
    for (const line of region.toString('utf8').split('\n').toReversed()) {
      last = mergeRunOptions(readLine(line), last)
      if (last.model && last.permissionMode) {
        return true
      }
    }
    return undefined
  })
  return last
}

/** A conversation's chat goes on with the model and effort it last ran on, not the new-chat pick,
 *  and never with more access than its terminal had or Settings gives. */
export async function adoptedRunOptions(
  agent: string,
  transcriptPath: string,
  seed: Readonly<Record<string, string>> | undefined
): Promise<Readonly<Record<string, string>> | undefined> {
  const read = agent === 'claude' ? claudeRunOptions : agent === 'codex' ? codexRunOptions : null
  if (!read) {
    return seed
  }
  // Access nothing recorded is not access the terminal is known to have had.
  const { permissionMode = 'ask', ...run } = await lastRunOptions(transcriptPath, read)
  const seeded = seed?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  return {
    ...(run.model ? run : seed),
    ...(seeded ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: stricter(permissionMode, seeded) } : {})
  }
}

/** Settings may leave access to the agent ('own'), which sets no limit, so the terminal's holds. */
function stricter(terminal: AgentChatPermissionMode, seeded: string): string {
  return isAgentChatPermissionMode(seeded) && accessRank(seeded) <= accessRank(terminal)
    ? seeded
    : terminal
}
