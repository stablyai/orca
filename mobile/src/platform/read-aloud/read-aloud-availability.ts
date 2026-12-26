// The fields of speech.readAloudServer.status the page reads.
type ReadAloudServerStatusSeen = { configured: boolean; unreadable?: string | null }

export type VoiceAvailabilityVerdict =
  | { kind: 'status'; status: ReadAloudServerStatusSeen }
  | { kind: 'method-missing' }
  | { kind: 'failed' }

/** Read aloud shows only where the host can synthesize: a stock or unconfigured host hides it. */
export function engineAvailability(verdict: VoiceAvailabilityVerdict): boolean {
  return verdict.kind === 'status' && verdict.status.configured && !verdict.status.unreadable
}

/**
 * Coded refusals arrive as `${code}: ${message}`. A phone asking a host that lacks the method gets
 * `forbidden` (the host's mobile allowlist answers before dispatch), other clients `method_not_found`.
 */
export function verdictFromStatusError(error: unknown): VoiceAvailabilityVerdict {
  const message = error instanceof Error ? error.message : ''
  return /^(forbidden|method_not_found):/.test(message)
    ? { kind: 'method-missing' }
    : { kind: 'failed' }
}
