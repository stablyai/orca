import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { placeGajaeCodeOpeningRule } from './gajae-code-opening-rule'

export const deliverGajaeCodeInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  // A chat without instructions still waits its turn, so it never opens on another chat's text.
  withoutText: true,
  launch: async ({ text }) => ({
    aroundSessionOpen: (cwd) => placeGajaeCodeOpeningRule(cwd, text)
  })
}
