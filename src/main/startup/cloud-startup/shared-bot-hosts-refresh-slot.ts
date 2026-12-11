let refreshSharedBotHostsHandler: (() => void) | null = null

export function setRefreshSharedBotHostsHandler(handler: (() => void) | null): void {
  refreshSharedBotHostsHandler = handler
}

export function refreshSharedBotHostsIfLoaded(): void {
  refreshSharedBotHostsHandler?.()
}
