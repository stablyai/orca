/** The worker is between restarts; it comes back by itself, so this is not a failed activation. */
export class PluginWorkerRestartingError extends Error {
  constructor(pluginKey: string) {
    super(`plugin ${pluginKey} is restarting`)
    this.name = 'PluginWorkerRestartingError'
  }
}
