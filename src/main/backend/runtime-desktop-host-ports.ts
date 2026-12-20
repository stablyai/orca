import type { RuntimeConstructionDependencies } from '../runtime/construction/runtime-construction-dependencies'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeDesktopWindowStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalSideEffectBatch } from '../../shared/terminal/output/terminal-side-effect-facts'

/** Desktop OS appearance source for the runtime's `system` mobile terminal palette. */
export type RuntimeSystemAppearancePort = {
  prefersDark: () => boolean
  onUpdated: (changed: () => void) => void | (() => void)
}

/** Electron/desktop-only runtime capabilities, supplied in-process by main or over host channels from a backend process. */
export type RuntimeDesktopHostPorts = {
  getSetupTerminalTitle?: () => string
  getDesktopWindowStatus?: () => RuntimeDesktopWindowStatus
  sendTerminalSideEffects?: (batch: TerminalSideEffectBatch) => void
  confirmBotSwitch?: OrcaRuntimeService['confirmBotSwitch']
  attachBrowserHost?: (runtime: OrcaRuntimeService) => void
  systemAppearance?: RuntimeSystemAppearancePort
  /** Electron `orca serve` runs with no desktop app, so it is a headless server like orcad. */
  headlessServer?: boolean
}

export type RuntimeAccountsHostPort = Pick<
  RuntimeConstructionDependencies,
  | 'prepareClaudeAuth'
  | 'getAdditionalAiVaultCodexHomePaths'
  | 'prepareAiVaultSessionResume'
  | 'prepareCodexStructuredLaunch'
  | 'resolveCodexStructuredLaunchHome'
  | 'prepareCodexCatalogProbeHome'
>

export type RuntimePairedEnvironmentsHostPort = Pick<
  RuntimeConstructionDependencies,
  'orchestrationEnvironmentTransport' | 'getPairedDeviceName' | 'getPairedDeviceAccount'
>

export type RuntimePtyHostPort = Pick<
  RuntimeConstructionDependencies,
  | 'getLocalProvider'
  | 'onPtyStopped'
  | 'canRecoverPersistentLocalPtys'
  | 'headlessTerminalScrollbackRows'
> & {
  awaitLocalPtyProviderStartup?: () => Promise<void>
  areFreshLocalPtysPersistent?: () => boolean
}
