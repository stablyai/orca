/** Why Orca itself retired a provider whose conversation it keeps; `restart` is its own quit or
 *  update, which the same runtime records (a later one attributes only a cut it did not see). */
export const AGENT_SESSION_ORCA_RETIREMENTS = [
  'idle',
  'account-switch',
  'outgrown',
  'restart'
] as const
export type AgentSessionOrcaRetirement = (typeof AGENT_SESSION_ORCA_RETIREMENTS)[number]

export function isAgentSessionOrcaRetirement(value: unknown): value is AgentSessionOrcaRetirement {
  return AGENT_SESSION_ORCA_RETIREMENTS.some((stop) => stop === value)
}

export type AgentSessionDeathEvidence = {
  kind: 'exit-observed' | 'kill-delivered' | 'pid-absent' | 'identity-mismatch'
  detail: string
  observedAt: number
  /** Fence of the owner (or reservation) this death is about; a fence names exactly one. Absent on
   *  evidence older builds wrote, which then speaks for no turn. */
  ownerFence?: number
  /** The provider exited unexpectedly and no failure held incoming mail at release. */
  resumeByMail?: true
  /** Last liveness proof by the transport holder; absent for surface release, failed start or older evidence. */
  lastProvenAliveAt?: number
  /** Quit/update/crash when the provider died with its runtime; absent for independent/unknown death. Keep open strings and read with isAgentSessionOrcaStopCause. */
  runtimeEnd?: string
  /** Orca retired the provider (idle window, account switch, outgrown launch, quit/update); absent for
   *  any other end and on evidence older builds wrote. Report-only: nothing decides on it. Keep
   *  open strings, as `runtimeEnd` does, and read with isAgentSessionOrcaRetirement. */
  orcaRetired?: AgentSessionOrcaRetirement | (string & {})
}
