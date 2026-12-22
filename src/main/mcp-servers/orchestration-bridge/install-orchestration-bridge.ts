import { join } from 'node:path'
import { confirmPluginAction } from '../../plugins/consent/plugin-action-confirmation'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mainWindow } from '../../window/app-window-registry'
import { OrchestrationBridge } from './orchestration-bridge'
import { setCodexOrchestrationBridge } from './orchestration-bridge-slot'

/** Returns the uninstall. */
export function installOrchestrationBridge(options: {
  runtime: OrcaRuntimeService
  userDataPath: string
  workspacesRoot: () => string
}): () => void {
  const folder = join(options.userDataPath, 'orchestration-bridge')
  const bridge = new OrchestrationBridge({
    runtime: options.runtime,
    policyFile: join(folder, 'policy.json'),
    auditFile: join(folder, 'audit.jsonl'),
    workspacesRoot: options.workspacesRoot,
    ask: async (question, signal) =>
      (await confirmPluginAction(mainWindow(), { ...question, confirmLabel: 'Send once' }, signal))
        .answer
  })
  setCodexOrchestrationBridge(bridge)
  return () => {
    setCodexOrchestrationBridge(null)
    void bridge.dispose()
  }
}
