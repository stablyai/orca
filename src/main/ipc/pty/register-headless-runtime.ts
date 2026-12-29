import type { RuntimeSystemAppearancePort } from '../../host/runtime-desktop-host-ports'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import type { FirstWindowStartupServicesResult } from '../../startup/pty-startup/first-window-startup-services'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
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
  desktop?: FirstWindowStartupServicesResult,
  windowRestoresTerminals = false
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
      onSystemThemeChanged: lifecycle?.systemAppearance?.onUpdated,
      awaitLocalPtyStartup: desktop ? () => desktop.localPtyReady : undefined,
      awaitLocalPtyProviderStartup: desktop ? () => desktop.localPtyProviderReady : undefined
    }
  })
  lifecycle?.onInstalled?.(session, {
    admitOwnership: admitPtySpawnOwnership,
    resolveSavedPaneOwner: resolvePersistedStablePaneOwner
  })
  if (!store) {
    return Promise.resolve()
  }
  if (!desktop) {
    return hydrateLocalPtyRegistryAtBoot(store)
  }
  const hydrated = desktop.localPtyProviderReady.then(() =>
    isHostShuttingDown() ? undefined : hydrateDesktopPtyRegistry(store, runtime)
  )
  return windowRestoresTerminals ? Promise.race([hydrated, desktop.firstWindowReady]) : hydrated
}
