import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export type RestartMarkerFilterOptions = {
  automatic?: boolean
  recordedSince?: number
  skipAutomatic?: (sessionId: string) => boolean | Promise<boolean>
  logger: StructuredAgentSessionLogger
}

/** Keeps only resumable markers and drops newly cut ones this launch leaves for a person. */
export async function filterRestartMarkers(
  markers: readonly AgentSessionResumeMarker[],
  isSessionClosed: (sessionId: string) => boolean,
  options: RestartMarkerFilterOptions
): Promise<AgentSessionResumeMarker[]> {
  const kept = markers.filter((marker) => !isSessionClosed(marker.sessionId))
  if (options.automatic !== true || !options.skipAutomatic) {
    return kept
  }
  const skipped = new Set<string>()
  for (const marker of kept) {
    if (marker.recordedAt < (options.recordedSince ?? Number.NEGATIVE_INFINITY)) {
      continue
    }
    const skip = await Promise.resolve(options.skipAutomatic(marker.sessionId)).catch(
      (error: unknown) => {
        options.logger.warn('checking whether to skip a deleted automation restart failed', {
          scope: 'restart-offer-skip',
          sessionId: marker.sessionId,
          error
        })
        return false
      }
    )
    if (skip) {
      skipped.add(marker.sessionId)
    }
  }
  return skipped.size === 0 ? kept : kept.filter((marker) => !skipped.has(marker.sessionId))
}
