export type AgentSessionProviderReceipt = {
  arm: (active: () => boolean) => (() => void) | undefined
  claudeUuidUsed: boolean
}
