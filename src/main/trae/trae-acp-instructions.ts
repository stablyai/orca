import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'

export const deliverTraeInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  launch: async ({ text }) => ({
    systemPrompt: { mode: 'append', content: [{ type: 'text', text }] }
  })
}
