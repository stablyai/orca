import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { createCursorSessionResumeState } from '../cursor/session-scanner-cursor-parser'

/** Grok's agent-host transcripts use the Cursor-compatible role/message format. */
export async function parseGrokAgentHostSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
) {
  const state = createCursorSessionResumeState(file, messages, 'grok')
  const input = openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan', signal)
  const lines = readTranscriptLines(input)
  try {
    for await (const line of lines) {
      throwIfAiVaultScanCancelled(signal)
      state.consumeLine(line)
      await waitForAiVaultScan(messages?.drain?.() ?? Promise.resolve(), signal)
    }
  } finally {
    input.destroy()
  }
  return state.finalize(platform)
}
