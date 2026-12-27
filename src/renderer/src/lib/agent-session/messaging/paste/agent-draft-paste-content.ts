import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import { readUtf8CodePointAt } from '../../../../../../shared/text/utf8-byte-limits'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  normalizeTerminalPasteLineEndings,
  wrapTerminalBracketedPasteText
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import {
  AGENT_DRAFT_PASTE_MAX_BYTES,
  getSanitizedUtf8ByteLengthForCodePoint,
  iterateAgentDraftPasteContentChunks,
  measureSanitizedUtf8ByteLength
} from '../../../../../../shared/terminal/input/agent-draft-paste-chunks'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  sendRuntimePtyInputBatchVerified,
  sendRuntimePtyInputVerified
} from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { isOwnershipReleaseHeld } from '@/runtime/window-ownership/pty-ownership-release-hold'
import { isOwnershipHandoffBlocked } from './agent-pty-ownership'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'

// Bracketed paste keeps generated prompts together without triggering per-character TUI edits.
export const AGENT_DRAFT_PASTE_DIRECT_MAX_BYTES = 64 * 1024
const AGENT_DRAFT_PASTE_PREFLIGHT_YIELD_CODE_UNITS = 256 * 1024

export type AgentDraftPtyInputWriter = (data: string) => boolean | Promise<boolean>
export type AgentDraftPtyInputBatchWriter = (
  chunks: readonly string[]
) => boolean | Promise<boolean>
export type AgentDraftPasteGuard = () => boolean | Promise<boolean>

export async function sendAgentDraftPasteContent(
  ptyId: string,
  content: string,
  inputKind: TerminalInputKind,
  writePty?: AgentDraftPtyInputWriter,
  writePtyBatch?: AgentDraftPtyInputBatchWriter,
  beforeFirstWrite?: AgentDraftPasteGuard,
  beforeEachWrite?: AgentDraftPasteGuard
): Promise<boolean> {
  return await runTerminalPtyInputTransaction(
    ptyId,
    async () =>
      (await sendAgentDraftPasteContentNow(
        ptyId,
        content,
        inputKind,
        writePty,
        writePtyBatch,
        beforeFirstWrite,
        beforeEachWrite
      )) !== null
  )
}

/** Callers owning the larger paste/Enter transaction must hold the lock; reacquiring here would deadlock.
 * Resolves to the draft's measured UTF-8 bytes once accepted, null when refused. */
export async function sendAgentDraftPasteContentNow(
  ptyId: string,
  content: string,
  inputKind: TerminalInputKind,
  writePty?: AgentDraftPtyInputWriter,
  writePtyBatch?: AgentDraftPtyInputBatchWriter,
  beforeFirstWrite?: AgentDraftPasteGuard,
  beforeEachWrite?: AgentDraftPasteGuard
): Promise<number | null> {
  if (content.length > AGENT_DRAFT_PASTE_MAX_BYTES) {
    return null
  }

  const terminalContent = normalizeTerminalPasteLineEndings(content)
  const ownershipGuarded = beforeEachWrite !== undefined
  const directMeasurement = measureSanitizedUtf8ByteLength(terminalContent, {
    stopAfterBytes: AGENT_DRAFT_PASTE_DIRECT_MAX_BYTES
  })
  if (!directMeasurement.exceededLimit) {
    if (ownershipGuarded && isOwnershipHandoffBlocked(ptyId)) {
      return null
    }
    if (!(await allowFirstWrite(beforeFirstWrite))) {
      return null
    }
    if (ownershipGuarded && isOwnershipHandoffBlocked(ptyId)) {
      return null
    }
    const accepted = await writeAgentDraftPtyInput(
      ptyId,
      wrapTerminalBracketedPasteText(terminalContent),
      inputKind,
      writePty
    )
    return accepted ? directMeasurement.byteLength : null
  }

  // Yield during size preflight so large generated prompts cannot pin the renderer before PTY writes.
  const byteLength = await measureSanitizedDraftPasteBytesWithinLimit(
    terminalContent,
    AGENT_DRAFT_PASTE_MAX_BYTES
  )
  if (byteLength === null || (ownershipGuarded && isOwnershipHandoffBlocked(ptyId))) {
    return null
  }
  if (!(await allowFirstWrite(beforeFirstWrite))) {
    return null
  }
  if (ownershipGuarded && isOwnershipHandoffBlocked(ptyId)) {
    return null
  }
  const accepted = await writeAgentDraftPasteChunks(
    ptyId,
    terminalContent,
    inputKind,
    writePty,
    writePtyBatch,
    beforeEachWrite
  )
  return accepted ? byteLength : null
}

async function allowFirstWrite(guard?: AgentDraftPasteGuard): Promise<boolean> {
  if (!guard) {
    return true
  }
  try {
    return (await guard()) !== false
  } catch {
    return false
  }
}

async function writeAgentDraftPasteChunks(
  ptyId: string,
  terminalContent: string,
  inputKind: TerminalInputKind,
  writePty?: AgentDraftPtyInputWriter,
  writePtyBatch?: AgentDraftPtyInputBatchWriter,
  beforeEachWrite?: AgentDraftPasteGuard
): Promise<boolean> {
  const ownershipGuarded = beforeEachWrite !== undefined
  let bracketedPasteOpen = false
  let wroteChunk = false
  const chunks = iterateAgentDraftPasteContentChunks(terminalContent)
  const closeOpenBracketedPaste = async (
    chunk: string,
    refusedBeforeWrite = false
  ): Promise<void> => {
    if (!bracketedPasteOpen || (!refusedBeforeWrite && chunk === BRACKETED_PASTE_END)) {
      return
    }
    if (ownershipGuarded) {
      if (isOwnershipHandoffBlocked(ptyId) || !(await allowFirstWrite(beforeEachWrite))) {
        return
      }
      if (isOwnershipHandoffBlocked(ptyId)) {
        return
      }
    }
    await closeAgentDraftBracketedPaste(ptyId, inputKind, writePty)
  }
  for (const chunk of chunks) {
    if (wroteChunk && beforeEachWrite && !(await allowFirstWrite(beforeEachWrite))) {
      // A transient refusal must not strand an already-open frame, but this fresh guard still owns the closer.
      await closeOpenBracketedPaste(chunk, true)
      return false
    }
    if (ownershipGuarded && isOwnershipHandoffBlocked(ptyId)) {
      return false
    }
    // Queue the opener, all remaining content chunks, and closer together if held during a window move.
    if (!getRemoteRuntimePtyOwner(ptyId) && isOwnershipReleaseHeld(ptyId)) {
      if (!writePty) {
        return await sendRuntimePtyInputBatchVerified(ptyId, [chunk, ...chunks], inputKind)
      }
      if (writePtyBatch) {
        try {
          return await writePtyBatch([chunk, ...chunks])
        } catch {
          return false
        }
      }
      if (bracketedPasteOpen && chunk !== BRACKETED_PASTE_END) {
        await closeAgentDraftBracketedPaste(ptyId, inputKind, writePty)
      }
      return false
    }
    let accepted = false
    try {
      accepted = await writeAgentDraftPtyInput(ptyId, chunk, inputKind, writePty)
    } catch {
      await closeOpenBracketedPaste(chunk)
      return false
    }
    if (!accepted) {
      await closeOpenBracketedPaste(chunk)
      return false
    }
    wroteChunk = true
    if (chunk === BRACKETED_PASTE_START) {
      bracketedPasteOpen = true
    } else if (chunk === BRACKETED_PASTE_END) {
      bracketedPasteOpen = false
    }
  }
  return true
}

/** Sanitized UTF-8 bytes of `content`, or null once they pass `maxBytes`. */
async function measureSanitizedDraftPasteBytesWithinLimit(
  content: string,
  maxBytes: number
): Promise<number | null> {
  let byteLength = 0
  let nextYieldAt = AGENT_DRAFT_PASTE_PREFLIGHT_YIELD_CODE_UNITS
  for (let index = 0; index < content.length; index += 1) {
    const codePoint = readUtf8CodePointAt(content, index)
    byteLength += getSanitizedUtf8ByteLengthForCodePoint(codePoint)
    if (byteLength > maxBytes) {
      return null
    }
    if (codePoint > 0xffff) {
      index += 1
    }
    if (index >= nextYieldAt) {
      await yieldToEventLoop()
      nextYieldAt = index + AGENT_DRAFT_PASTE_PREFLIGHT_YIELD_CODE_UNITS
    }
  }
  return byteLength
}

async function writeAgentDraftPtyInput(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  writePty?: AgentDraftPtyInputWriter
): Promise<boolean> {
  return writePty ? await writePty(data) : await sendRuntimePtyInputVerified(ptyId, data, inputKind)
}

async function closeAgentDraftBracketedPaste(
  ptyId: string,
  inputKind: TerminalInputKind,
  writePty?: AgentDraftPtyInputWriter
): Promise<void> {
  try {
    // Close bracketed-paste mode even after a content write fails.
    await writeAgentDraftPtyInput(ptyId, BRACKETED_PASTE_END, inputKind, writePty)
  } catch {
    // The original write already failed; callers only need the paste to fail closed.
  }
}
