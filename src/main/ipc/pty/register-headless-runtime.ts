import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from './host-env/types'
import { installPtyIpc } from './register-handlers'
import { hydrateLocalPtyRegistryAtBoot } from '../../memory/hydrate-local-pty-registry'

export function registerHeadlessPtyRuntime(
  runtime: OrcaRuntimeService,
  getSelectedCodexHomePath?: GetSelectedCodexHomePath,
  getSettings?: () => GlobalSettings,
  prepareClaudeAuth?: PrepareClaudeAuth,
  store?: Store,
  prepareCodexSessionResume?: PrepareCodexSessionResume,
  lifecycle?: {
    onInstalled?: (session: ReturnType<typeof installPtyIpc>) => void
    onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
    onPtyExit?: (id: string, exitSequence: number) => void
  }
): Promise<void> {
  const session = installPtyIpc({
    runtime,
    getSelectedCodexHomePath,
    getSettings,
    prepareClaudeAuth,
    store,
    options: {
      prepareCodexSessionResume,
      onCodexHomePtySpawned: lifecycle?.onCodexHomePtySpawned,
      onPtyExit: lifecycle?.onPtyExit
    }
  })
  lifecycle?.onInstalled?.(session)
  if (!store) {
    return Promise.resolve()
  }
  // Only a complete census lists every restored chat; on a partial one, missing panes would sweep their saved records.
  return hydrateLocalPtyRegistryAtBoot(store).then((complete) => {
    if (complete) {
      runtime.startChatAgentWatchdogAtBoot()
    }
  })
}
