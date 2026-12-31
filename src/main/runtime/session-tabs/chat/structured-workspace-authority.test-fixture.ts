import type { ChatTabsPart } from './chat-tabs-part'

export const availableRevealWorkspace: ChatTabsPart['prepareStructuredAgentSessionRevealWorkspace'] =
  async () => ({
    current: () => true,
    check: () => {},
    release: Object.assign(() => {}, { isCurrent: () => true })
  })
