import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { wslGatedReaddir } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { basename, dirname, extname, join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ResumableSessionParseState } from '../../session-scanner-types'

// Infer lineage from stamp_UUID artifact directories: task transcripts are label-named and omit parentSession (#9330).
const OMP_SESSION_DIR_NAME = String.raw`\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`

const OMP_SESSION_ARTIFACT_DIR_PATTERN = new RegExp(`^${OMP_SESSION_DIR_NAME}$`, 'i')

/** Walk workspace buckets but not task artifact dirs; OMP lists only top-level conversations (#9330). */
export function isOmpConversationDirectory(name: string, depth: number): boolean {
  return depth === 0 || !OMP_SESSION_ARTIFACT_DIR_PATTERN.test(name)
}

export function ompArtifactDirFor(transcriptFilePath: string): string {
  const stem = basename(transcriptFilePath, extname(transcriptFilePath))
  return join(dirname(transcriptFilePath), stem)
}

export function isOmpSubagentTranscriptFileName(name: string, isFile: boolean): boolean {
  return isFile && extname(name).toLowerCase() === '.jsonl'
}

/** Count direct task transcripts only; nested artifacts and grandchildren belong to their own parents. */
export async function countOmpSubagentTranscripts(
  transcriptFilePath: string,
  signal?: AbortSignal
): Promise<number> {
  let entries
  try {
    entries = await waitForAiVaultScan(
      wslGatedReaddir(ompArtifactDirFor(transcriptFilePath), 'scan', signal),
      signal
    )
  } catch {
    throwIfAiVaultScanCancelled(signal)
    return 0
  }
  return entries.filter((entry) => isOmpSubagentTranscriptFileName(entry.name, entry.isFile()))
    .length
}

/** Count OMP rows on the transcript-owning host only; remote walks supply their own counts. */
export function withOmpSubagentTranscriptCount(
  state: ResumableSessionParseState,
  transcriptFilePath: string
): ResumableSessionParseState {
  return {
    consumeLine: (line) => state.consumeLine(line),
    identity: () => state.identity?.() ?? null,
    clone: () => withOmpSubagentTranscriptCount(state.clone(), transcriptFilePath),
    touchFile: (file) => state.touchFile(file),
    finalize: async (platform, options) => {
      const session = await state.finalize(platform, options)
      const ownsTranscriptDisk =
        !options?.executionHostId || options.executionHostId === LOCAL_EXECUTION_HOST_ID
      if (session?.agent !== 'omp' || !ownsTranscriptDisk) {
        return session
      }
      return {
        ...session,
        subagentTranscriptCount: await countOmpSubagentTranscripts(
          transcriptFilePath,
          options?.signal
        )
      }
    }
  }
}
