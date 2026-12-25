import type { BotModelRelayController } from './bot-model-relay-controller'
import type { RelayClaimTerminalEvent } from './bot-model-relay-controller-support'

let active: BotModelRelayController | null = null
const terminalListeners = new Set<(event: RelayClaimTerminalEvent) => void>()

/** The host's relay controller; shell-free readers such as the bot run watcher read claims here. */
export function setBotModelRelayController(controller: BotModelRelayController | null): void {
  active = controller
}

export function getBotModelRelayController(): BotModelRelayController | null {
  return active
}

export function subscribeBotModelRelayClaimEnded(
  listener: (event: RelayClaimTerminalEvent) => void
): () => void {
  terminalListeners.add(listener)
  return () => {
    terminalListeners.delete(listener)
  }
}

export function emitBotModelRelayClaimEnded(event: RelayClaimTerminalEvent): void {
  for (const listener of terminalListeners) {
    try {
      listener(event)
    } catch (error) {
      console.warn('[bots] model relay claim listener failed', error)
    }
  }
}

/** True when another model carries a failed turn on; false when its failure stands. */
export async function botModelRelayTookTurnOver(
  sessionId: string,
  turnIds: readonly string[]
): Promise<boolean> {
  return (await active?.turnTakenOver(sessionId, turnIds)) === true
}
