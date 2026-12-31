const listeners = new Set<(pluginKey: string) => void>()

/** Hears each plugin the person uninstalls, as it is removed; returns an unsubscribe. */
export function onPluginRemoved(listener: (pluginKey: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Told only by the uninstall path: a plugin missing from a discovery is not removed. */
export function notifyPluginRemoved(pluginKey: string): void {
  for (const listener of listeners) {
    listener(pluginKey)
  }
}

type RemovingListener = (pluginKey: string) => Promise<void>
const removingListeners = new Set<RemovingListener>()

/** Runs once nothing new of the plugin is let in and before it is stopped; a rejection stops the uninstall. */
export function onPluginRemoving(listener: RemovingListener): () => void {
  removingListeners.add(listener)
  return () => removingListeners.delete(listener)
}

export async function preparePluginRemoval(pluginKey: string): Promise<void> {
  for (const listener of removingListeners) {
    await listener(pluginKey)
  }
}
