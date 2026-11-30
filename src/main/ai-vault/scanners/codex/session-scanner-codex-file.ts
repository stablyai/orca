import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { parseCodexSessionLines } from './session-scanner-codex-parser'
import { readCodexSessionIndexTitle } from './session-scanner-codex-title-index'

export async function parseCodexSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  codexHome: string | null = null,
  executionHostId?: ExecutionHostId,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  // readline decodes UTF-8 across chunk boundaries, so both streams stay binary.
  const raw = openTranscriptReadStream(file.path, {}, 'scan')
  const input = isZstdTranscriptPath(file.path) ? zstdTranscriptStream(raw) : raw
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    return await parseCodexSessionLines({
      file,
      lines,
      platform,
      codexHome,
      executionHostId,
      messages,
      titleReader: (sessionId) => readCodexSessionIndexTitle(file.path, codexHome, sessionId)
    })
  } finally {
    // readline.close() leaves its input open; an abandoned zstd decoder would keep inflating.
    lines.close()
    input.destroy()
  }
}
