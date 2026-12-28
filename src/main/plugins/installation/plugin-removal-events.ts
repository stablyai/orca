type Listener = (pluginKey: string) => void | Promise<void>
const listeners = new Set<Listener>()

/** Hears each plugin the person uninstalls, as it is removed; returns an unsubscribe. */
export function onPluginRemoved(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Told only by the uninstall path: a plugin missing from a discovery is not removed. */
export async function notifyPluginRemoved(pluginKey: string): Promise<void> {
  for (const listener of listeners) {
    await listener(pluginKey)
  }
}
