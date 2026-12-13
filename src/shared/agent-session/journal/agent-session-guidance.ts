export type GuidanceOnly = {
  primaryTurnId: string
  primaryClientMessageId: string
  providerSessionId: string
  acquisitionGeneration: string
  relayId: string | null
  primaryRpcId: number
  guideRpcId: number
  expectedRowRevision: number
  stop?: { reason: 'stop' | 'close'; stoppedAt: number }
}

export type GuideReservation = {
  marker: GuidanceOnly
  commit: () => void
  release: () => void
}
