/** Orca itself refuses to run the plugin as it is; another try gives the same answer. */
export class PluginWorkerRefusedError extends Error {
  override readonly name = 'PluginWorkerRefusedError'
}
