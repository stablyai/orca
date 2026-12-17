import { join } from 'node:path'
import type { StatsCollector } from '../stats/collector'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { toAgentStatusIpcPayload } from '../agent-hooks/server/server-status-identity'
import { agentHookRuntimeDeps } from '../agent-hooks/runtime/agent-hook-runtime-deps'
import { getLocalPtyProvider } from '../ipc/pty/provider/registry'
import { dropUnhostedClientBrowserTabs } from '../runtime/browser/client-pages/client-hosted-browser-tab-records'
import type { RuntimeConstructionDependencies } from '../runtime/construction/runtime-construction-dependencies'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { TopoRuntimeService } from '../runtime/topo-runtime'
import { setFreshLocalPtysPersistentCheck } from '../runtime/hosts/runtime-status-degradations'
import {
  AgentStatusObservedPaneIdentities,
  type AgentStatusObservedPaneIdentityCapture
} from '../runtime/terminal/identity/agent-status-observed-pane-identity'
import { skillPackageDownloadOrigins } from '../skills/package-download/skill-package-download-origins'
import type {
  RuntimeAccountsHostPort,
  RuntimeDesktopHostPorts,
  RuntimePairedEnvironmentsHostPort,
  RuntimePtyHostPort
} from './runtime-desktop-host-ports'

export type SharedRuntimeConstructionOptions = {
  store: RuntimeStore
  stats: StatsCollector
  agentSessionClaimSigner?: RuntimeConstructionDependencies['agentSessionClaimSigner']
  agentHookServer: AgentHookServer
  /** Callers that buffer hook status before construction pass the same instance here. */
  observedPaneIdentities?: AgentStatusObservedPaneIdentities
  attestAgentHookCompatibilityAuthority?: boolean
  legacyStructuredSessionTabIds?: readonly string[]
  servedTopoProfileId?: string
  skillTransactionRecovery?: Promise<unknown>
  applySessionSearchSettings?: RuntimeConstructionDependencies['applySessionSearchSettings']
  workspaceSleepPlatform?: RuntimeConstructionDependencies['workspaceSleepPlatform']
  desktopHost?: RuntimeDesktopHostPorts
  accounts?: RuntimeAccountsHostPort
  pairedEnvironments?: RuntimePairedEnvironmentsHostPort
  ptyHost?: RuntimePtyHostPort
}

export type SharedRuntimeConstructionResult = {
  runtime: TopoRuntimeService
  observedPaneIdentities: AgentStatusObservedPaneIdentities
}

export type SharedRuntimeHostAttachmentOptions = {
  desktopHost?: RuntimeDesktopHostPorts
}

export function buildSharedRuntimeConstructionDeps(options: SharedRuntimeConstructionOptions): {
  deps: RuntimeConstructionDependencies
  observedPaneIdentities: AgentStatusObservedPaneIdentities
} {
  const { store, agentHookServer, desktopHost, accounts, pairedEnvironments, ptyHost } = options
  const observedPaneIdentities =
    options.observedPaneIdentities ?? new AgentStatusObservedPaneIdentities()
  const deps: RuntimeConstructionDependencies = {
    ...(options.legacyStructuredSessionTabIds !== undefined
      ? { legacyStructuredSessionTabIds: options.legacyStructuredSessionTabIds }
      : {}),
    ...(desktopHost?.getSetupTerminalTitle
      ? { getSetupTerminalTitle: desktopHost.getSetupTerminalTitle }
      : {}),
    ...agentHookRuntimeDeps(
      agentHookServer,
      observedPaneIdentities,
      () => store.getSettings?.() ?? {}
    ),
    ...accounts,
    ...(options.agentSessionClaimSigner
      ? { agentSessionClaimSigner: options.agentSessionClaimSigner }
      : {}),
    // Resolve lazily because daemon swaps replace the provider after construction.
    getLocalProvider: ptyHost?.getLocalProvider ?? (() => getLocalPtyProvider()),
    ...(ptyHost?.onPtyStopped ? { onPtyStopped: ptyHost.onPtyStopped } : {}),
    ...(desktopHost?.sendTerminalSideEffects
      ? { onTerminalSideEffects: desktopHost.sendTerminalSideEffects }
      : {}),
    // Headless hosts cannot promote into desktop windows unless a desktop host port says otherwise.
    getDesktopWindowStatus: desktopHost?.getDesktopWindowStatus ?? (() => 'blocked'),
    ...(options.servedTopoProfileId !== undefined
      ? { servedTopoProfileId: options.servedTopoProfileId }
      : {}),
    ...(options.attestAgentHookCompatibilityAuthority
      ? {
          attestAgentHookCompatibilityAuthority: (candidate) =>
            agentHookServer.attestCompatibilityAuthority(candidate)
        }
      : {}),
    ...(ptyHost?.canRecoverPersistentLocalPtys
      ? { canRecoverPersistentLocalPtys: ptyHost.canRecoverPersistentLocalPtys }
      : {}),
    ...(ptyHost?.headlessTerminalScrollbackRows !== undefined
      ? { headlessTerminalScrollbackRows: ptyHost.headlessTerminalScrollbackRows }
      : {}),
    ...pairedEnvironments,
    ...(options.workspaceSleepPlatform
      ? { workspaceSleepPlatform: options.workspaceSleepPlatform }
      : {}),
    ...(options.applySessionSearchSettings
      ? { applySessionSearchSettings: options.applySessionSearchSettings }
      : {}),
    ...(options.skillTransactionRecovery !== undefined
      ? { skillTransactionRecovery: options.skillTransactionRecovery }
      : {})
  }
  return { deps, observedPaneIdentities }
}

/** Single plain-Node runtime constructor shared by Electron desktop and headless/backend hosts. */
export function createSharedTopoRuntime(
  options: SharedRuntimeConstructionOptions
): SharedRuntimeConstructionResult {
  const { deps, observedPaneIdentities } = buildSharedRuntimeConstructionDeps(options)
  const runtime = new TopoRuntimeService(options.store, options.stats, deps)
  if (options.ptyHost?.awaitLocalPtyProviderStartup) {
    runtime.setLocalPtyProviderStartupAwaiter(options.ptyHost.awaitLocalPtyProviderStartup)
  }
  if (options.ptyHost?.areFreshLocalPtysPersistent) {
    setFreshLocalPtysPersistentCheck(runtime, options.ptyHost.areFreshLocalPtysPersistent)
  }
  return { runtime, observedPaneIdentities }
}

export function bindSharedRuntimeAgentHooks(
  runtime: TopoRuntimeService,
  agentHookServer: AgentHookServer,
  observedPaneIdentities: AgentStatusObservedPaneIdentities,
  observedStatusCapture?: AgentStatusObservedPaneIdentityCapture
): () => void {
  agentHookServer.setCliWriterExecutionMatcher(observedPaneIdentities, runtime)
  agentHookServer.setClaudePermissionHolds(runtime.terminalWorkerApprovals)
  // Both desktop main and headless topod record live resume state for their own panes so crashes preserve agent resume.
  const recordResume = (enriched: Parameters<typeof toAgentStatusIpcPayload>[0]): void =>
    runtime.recordHookStatusResume(toAgentStatusIpcPayload(enriched))
  const unsubscribeEnriched = agentHookServer.subscribeEnrichedStatus(recordResume)
  const unsubscribeClear = agentHookServer.subscribePaneStatusClear((clear) =>
    runtime.forgetHookStatusResume(clear)
  )
  const unsubscribeDrop = agentHookServer.subscribeStatusDrop((paneKey) =>
    runtime.forgetHookStatusResume({ paneKey })
  )
  observedStatusCapture?.attach(runtime, recordResume, (clear) =>
    runtime.forgetHookStatusResume(clear)
  )
  return () => {
    unsubscribeEnriched()
    unsubscribeClear()
    unsubscribeDrop()
  }
}

/** Rehydrates browser state and attaches optional desktop browser and appearance ports. */
export function attachSharedRuntimeHostPorts(
  runtime: TopoRuntimeService,
  options: SharedRuntimeHostAttachmentOptions
): void {
  // Rehydrate before clients attach so restarted runtimes can return their owned pages.
  runtime.rehydrateClientHostedBrowserPages()
  dropUnhostedClientBrowserTabs(runtime)
  options.desktopHost?.attachBrowserHost?.(runtime)
  if (options.desktopHost?.systemAppearance) {
    const { prefersDark, onUpdated } = options.desktopHost.systemAppearance
    runtime.followSystemAppearance(prefersDark, (changed) => {
      onUpdated(changed)
    })
  }
}

export function configureSharedBotShareClient(
  runtime: TopoRuntimeService,
  options: { userDataPath: string; isPackaged: boolean }
): void {
  const { userDataPath, isPackaged } = options
  runtime.setBotShareClient(
    async () =>
      (await import('../bots/sharing/bot-share-client')).BotShareClient.forProfile(userDataPath),
    {
      temporaryRoot: join(userDataPath, 'bot-share-downloads'),
      allowedOrigins: skillPackageDownloadOrigins(!isPackaged),
      requireHttps: isPackaged
    }
  )
}
