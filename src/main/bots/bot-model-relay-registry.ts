import type { BotModelRelayController } from './bot-model-relay-controller'

let active: BotModelRelayController | null = null

/** The host's relay controller; shell-free readers such as the bot run watcher read claims here. */
export function setBotModelRelayController(controller: BotModelRelayController | null): void {
  active = controller
}

export function getBotModelRelayController(): BotModelRelayController | null {
  return active
}

/** True when another model carries a failed turn on; false when its failure stands. */
export async function botModelRelayTookTurnOver(
  sessionId: string,
  turnIds: readonly string[]
): Promise<boolean> {
  return (await active?.turnTakenOver(sessionId, turnIds)) === true
}
