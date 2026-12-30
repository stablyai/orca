/** The key clients see for a discovered plugin; the list and dev-folder removal share it. */
export function listedPluginKey(plugin: { pluginKey?: string }, index: number): string {
  // Invalid dev paths may expose private absolute paths; use opaque identities for clients.
  return plugin.pluginKey ?? `invalid-development-plugin-${index + 1}`
}
