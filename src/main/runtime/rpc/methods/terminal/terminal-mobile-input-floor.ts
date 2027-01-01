import type { TerminalViewsPart } from '../../../terminal/view/terminal-views-part'

export type MobileInputFloorClaimHolder = {
  current: ReturnType<TerminalViewsPart['beginMobileInputFloor']>
}

export async function commitMobileInputFloorClaim(
  claim: MobileInputFloorClaimHolder
): Promise<void> {
  const current = claim.current
  if (!current) {
    return
  }
  try {
    await current.commit()
  } finally {
    // After runtime yields, reserve again if desktop reclaimed the floor before the next write.
    if (claim.current === current) {
      claim.current = null
    }
  }
}

export function reserveTerminalSendInput(
  runtime: Pick<TerminalViewsPart, 'beginMobileInputFloor'>,
  claim: MobileInputFloorClaimHolder,
  mobileClientId: string | null | undefined,
  reserveReply?: (ptyId: string) => void,
  requireMobileFloor = true
): ((ptyId: string) => void) | undefined {
  if (!reserveReply && !mobileClientId) {
    return undefined
  }
  return (ptyId) => {
    reserveReply?.(ptyId)
    if (mobileClientId) {
      const next = runtime.beginMobileInputFloor(ptyId, mobileClientId)
      if (!next && requireMobileFloor) {
        throw new Error('mobile_input_floor_unavailable')
      }
      claim.current = next
    }
  }
}
