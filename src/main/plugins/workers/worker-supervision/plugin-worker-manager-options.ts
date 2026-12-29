import type { PluginWorkerPanelPost } from '../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { PluginWorkerHostCallExecutor } from '../parent-process/plugin-host-process-types'
import type { PluginWorkerFactory, PluginWorkerSpawnSpec } from './plugin-worker-startup'

export type PluginWorkerManagerOptions = {
  entryPath: string
  maxActive?: number
  idleReapMs?: number
  workerFactory?: PluginWorkerFactory
  /** `worker` is what the calling worker was started as; its plugin may have been updated since. */
  executeHostCall: (
    worker: PluginWorkerSpawnSpec,
    ...call: Parameters<PluginWorkerHostCallExecutor>
  ) => ReturnType<PluginWorkerHostCallExecutor>
  onPanelPost?: (pluginKey: string, post: PluginWorkerPanelPost) => void
  log: (pluginKey: string) => (level: 'info' | 'warn' | 'error', line: string) => void
  onWorkerStateChange: (pluginKey: string) => void
}
