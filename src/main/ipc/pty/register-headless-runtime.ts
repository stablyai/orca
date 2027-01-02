import type { RuntimeSystemAppearancePort } from '../../host/runtime-desktop-host-ports'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../pty/host-env/types'
import { admitPtySpawnOwnership } from './pane/spawn-registration'
import { resolvePersistedStablePaneOwner } from './pane/stable-owner'
import { installPtyIpc } from './register-handlers'
import {
  hydrateDesktopPtyRegistry,
  hydrateLocalPtyRegistryAtBoot
} from '../../memory/hydrate-local-pty-registry'

export function registerHeadlessPtyRuntime(
  runtime: OrcaRuntimeService,
  getSelectedCodexHomePath?: GetSelectedCodexHomePath,
  getSettings?: () => GlobalSettings,
  prepareClaudeAuth?: PrepareClaudeAuth,
  store?: Store,
  prepareCodexSessionResume?: PrepareCodexSessionResume,
  lifecycle?: {
    systemAppearance?: RuntimeSystemAppearancePort
    onInstalled?: (
      session: ReturnType<typeof installPtyIpc>,
      hooks: {
        admitOwnership: typeof admitPtySpawnOwnership
        resolveSavedPaneOwner: typeof resolvePersistedStablePaneOwner
      }
    ) => void
    onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
    onPtyExit?: (id: string, exitSequence: number) => void
    onRuntimePtyAttached?: (
      id: string,
      incarnationId: string | undefined,
      provider: IPtyProvider
    ) => void
  },
  desktop?: { trustSavedRows: boolean }
): Promise<void> {
  const session = installPtyIpc({
    runtime,
    getSelectedCodexHomePath,
    getSettings,
    prepareClaudeAuth,
    store,
    options: {
      prepareCodexSessionResume,
      ...lifecycle,
      systemPrefersDark: lifecycle?.systemAppearance?.prefersDark,
      onSystemThemeChanged: lifecycle?.systemAppearance?.onUpdated
    }
  })
  lifecycle?.onInstalled?.(session, {
    admitOwnership: admitPtySpawnOwnership,
    resolveSavedPaneOwner: resolvePersistedStablePaneOwner
  })
  if (!store) {
    return Promise.resolve()
  }
  const hydrated = desktop
    ? hydrateDesktopPtyRegistry(store, runtime, desktop.trustSavedRows)
    : hydrateLocalPtyRegistryAtBoot(store)
  return hydrated.then(() => {
    runtime.parts.restarts.startChatAgentWatchdog()
  })
}
