// Why a control ended 4401 while its challenge was open, as one of a fixed set for metrics.
// The close reason is peer-supplied: it is only matched here, never stored or logged.
//   clock_skew: its clock put the challenge outside its freshness window
//   resume_declined: it asked to resume and the relay offered a new session; it dials again (normal)
//   origin_mismatch: the relay signed another origin than the one it dialled
//   transcript: another signed field differs
//   proof_refused: the relay refused the answer, and the desktop echoed that close back
//   other: anything else, or a peer that names no check
export type ChallengeRejection =
  | 'clock_skew'
  | 'resume_declined'
  | 'origin_mismatch'
  | 'transcript'
  | 'proof_refused'
  | 'other'

// ControlHandshake.onProof's close reason.
export const INVALID_HOST_PROOF = 'invalid host proof'

const REJECTION = /^(?:Error: )?invalid host challenge: (?:(clock_skew)\(|transcript:(\S+))/
// Desktops before the clock_skew reason named these checks.
const CLOCK_CHECKS = /^(?:issuedAt-not-future|not-expired)\(/

export function challengeRejection(reason: string): ChallengeRejection {
  if (reason === INVALID_HOST_PROOF) {
    return 'proof_refused'
  }
  const match = REJECTION.exec(reason)
  if (!match) {
    return 'other'
  }
  const checks = match[2]?.split('+') ?? []
  if (checks.includes('resumeRequested')) {
    return 'resume_declined'
  }
  if (checks.includes('relayOrigin')) {
    return 'origin_mismatch'
  }
  return checks.every((check) => CLOCK_CHECKS.test(check)) ? 'clock_skew' : 'transcript'
}
