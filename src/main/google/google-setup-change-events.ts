// Announces saved Google setup run updates without eagerly loading or instantiating GoogleSetupRuns.

type Listener = (botId: string) => void

const listeners = new Set<Listener>()

export function onGoogleSetupRunChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function announceGoogleSetupRunChanged(botId: string): void {
  for (const listener of listeners) {
    listener(botId)
  }
}
