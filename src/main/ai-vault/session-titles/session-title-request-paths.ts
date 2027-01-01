import type { AiVaultSessionTitleRequest } from '#shared/ai-vault/contracts/ai-vault-session-title'
import { toHostReadableTranscriptPath } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import {
  isDeterministicTranscriptReadMiss,
  wslTranscriptFsRefusal
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'

export function resolveHostReadableAiVaultTitleRequests(
  requests: AiVaultSessionTitleRequest[],
  signal?: AbortSignal,
  onTransientFailure?: (request: AiVaultSessionTitleRequest) => void
): Promise<AiVaultSessionTitleRequest[]> {
  return Promise.all(
    requests.map(async (request): Promise<AiVaultSessionTitleRequest> => {
      if (!request.transcriptPath || signal?.aborted) {
        return request
      }
      let transcriptPath: string | null
      try {
        transcriptPath = await toHostReadableTranscriptPath(request.transcriptPath)
      } catch (error) {
        // A stalled distro falls back to an id-only request without failing other titles.
        if (!isDeterministicTranscriptReadMiss(wslTranscriptFsRefusal(error))) {
          onTransientFailure?.(request)
        }
        transcriptPath = null
      }
      return transcriptPath && !signal?.aborted
        ? { ...request, transcriptPath }
        : { agent: request.agent, sessionId: request.sessionId }
    })
  )
}
