import { readMovedPtysFrom } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { join } from 'node:path'
import { readHistoryDepthFrom } from '../daemon/history/restoration/terminal-history-depth'
import type { StatsCollector } from '../stats/collector'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { toAgentStatusIpcPayload } from '../agent-hooks/server/rows/status-ipc-payload'
import { installAgentTurnWorktreeActivity } from '../agent-hooks/runtime/agent-turn-worktree-activity'
import { agentHookRuntimeDeps } from '../agent-hooks/runtime/agent-hook-runtime-deps'
import { getLocalPtyProvider } from '../providers/pty/registry'
import { dropUnhostedClientBrowserTabs } from '../runtime/browser/client-pages/client-hosted-browser-tab-records'
import type { RuntimeConstructionDependencies } from '../runtime/construction/runtime-construction-dependencies'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { endsInClaudeDialog } from '../runtime/terminal/wait/claude-open-dialog-hold'
import { installWindowlessWorktreeChangeCheck } from '../runtime/workspaces/catalog/windowless-worktree-change-check'
import { setFreshLocalPtysPersistentCheck } from '../runtime/hosts/runtime-status-degradations'
import {
  AgentStatusObservedPaneIdentities,
  type AgentStatusObservedPaneIdentityCapture
} from '../runtime/terminal/identity/agent-status-observed-pane-identity'
import { ArtifactCloudService } from '../artifacts/artifact-cloud-service'
import { SkillCloudService } from '../skills/cloud/skill-cloud-package-service'
import { isArtifactSharingEnabled } from '#shared/artifacts/artifact-sharing-gate'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { skillPackageDownloadOrigins } from '../skills/runtime-transfer/skill-package-download-origins'
import type {
  RuntimeAccountsHostPort,
  RuntimeDesktopHostPorts,
  RuntimePairedEnvironmentsHostPort,
  RuntimePtyHostPort
} from '../host/runtime-desktop-host-ports'

export type SharedRuntimeConstructionOptions = {
  store: RuntimeStore
  stats: StatsCollector
  agentSessionClaimSigner?: RuntimeConstructionDependencies['agentSessionClaimSigner']
  agentHookServer: AgentHookServer
  /** Callers that buffer hook status before construction pass the same instance here. */
  observedPaneIdentities?: AgentStatusObservedPaneIdentities
  legacyStructuredSessionTabIds?: readonly string[]
  servedOrcaProfileId?: string
  skillTransactionRecovery?: Promise<unknown>
  applySessionSearchSettings?: RuntimeConstructionDependencies['applySessionSearchSettings']
  workspaceSleepPlatform?: RuntimeConstructionDependencies['workspaceSleepPlatform']
  desktopHost?: RuntimeDesktopHostPorts
  accounts?: RuntimeAccountsHostPort
  pairedEnvironments?: RuntimePairedEnvironmentsHostPort
  ptyHost?: RuntimePtyHostPort
}

export type SharedRuntimeConstructionResult = {
  runtime: OrcaRuntimeService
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
    ...(options.servedOrcaProfileId !== undefined
      ? { servedOrcaProfileId: options.servedOrcaProfileId }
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
export function createSharedOrcaRuntime(
  options: SharedRuntimeConstructionOptions
): SharedRuntimeConstructionResult {
  const { deps, observedPaneIdentities } = buildSharedRuntimeConstructionDeps(options)
  const { store } = options
  readHistoryDepthFrom(() => store?.getSettings?.().terminalScrollbackRows)
  readMovedPtysFrom(() =>
    (store?.getWorkspaceSessionHostIds() ?? []).map((hostId) => store!.getWorkspaceSession(hostId))
  )
  const runtime = new OrcaRuntimeService(options.store, options.stats, deps)
  // Fixed at startup: orcad has no desktop host, and Electron serve says so.
  if (!options.desktopHost || options.desktopHost.headlessServer) {
    runtime.parts.window.markHeadlessServer()
  }
  if (options.ptyHost?.awaitLocalPtyProviderStartup) {
    runtime.parts.ptyHost.setLocalPtyProviderStartupAwaiter(
      options.ptyHost.awaitLocalPtyProviderStartup
    )
  }
  if (options.ptyHost?.areFreshLocalPtysPersistent) {
    setFreshLocalPtysPersistentCheck(runtime, options.ptyHost.areFreshLocalPtysPersistent)
  }
  void runtime.parts.output.restorePersonTyping()
  return { runtime, observedPaneIdentities }
}

export function bindSharedRuntimeAgentHooks(
  runtime: OrcaRuntimeService,
  agentHookServer: AgentHookServer,
  observedPaneIdentities: AgentStatusObservedPaneIdentities,
  observedStatusCapture?: AgentStatusObservedPaneIdentityCapture
): () => void {
  agentHookServer.setCliWriterExecutionMatcher(observedPaneIdentities, runtime)
  agentHookServer.setClaudePermissionHolds(runtime.parts.workers.terminalWorkerApprovals)
  agentHookServer.setTypingDeviceReader({
    isOn: () => runtime.parts.host.store?.getSettings?.().experimentalTypingDeviceContext === true,
    deviceNameOf: (paneKey) => {
      const { host, records } = runtime.parts
      const ptyId = records.getLivePtyIdForPaneKey(paneKey)
      const typedBy = ptyId ? records.terminalRunFacts.readTypedBy(ptyId) : undefined
      if (typedBy?.by === 'device') {
        const named = typedBy.phone ?? typedBy.computer
        // A teammate's device is on file under the teammate's own name, which is no device's.
        return named ?? (typedBy.own === false ? null : host.pairedDeviceName(typedBy.deviceId))
      }
      return typedBy?.by === 'host' ? host.readMachineName() : null
    }
  })
  agentHookServer.setOpenDialogReader(async (paneKey) => {
    const { records, screens } = runtime.parts
    const ptyId = records.getLivePtyIdForPaneKey(paneKey)
    if (!ptyId) {
      return false
    }
    await screens.trustedScreens.catchUp(ptyId)
    return endsInClaudeDialog(screens.trustedScreens.read(ptyId)?.lines ?? [])
  })
  // Both desktop main and headless orcad record live resume state for their own panes so crashes preserve agent resume.
  const recordResume = (enriched: Parameters<typeof toAgentStatusIpcPayload>[0]): void =>
    runtime.parts.resume.recordHookStatusResume(toAgentStatusIpcPayload(enriched))
  const unsubscribeEnriched = agentHookServer.subscribeEnrichedStatus(recordResume)
  const { askedPrompts } = runtime.parts.agents
  const unsubscribeAsked = agentHookServer.subscribeEnrichedStatus((row) =>
    askedPrompts.follow(row.paneKey, row.payload, () => {
      const list = runtime.parts.tabs.getStatusTabList(row)
      if (list) {
        runtime.parts.tabs.touchSessionTabList(list, { statusPaneKeys: [row.paneKey] })
      }
    })
  )
  const unsubscribeClear = agentHookServer.subscribePaneStatusClear((clear) => {
    runtime.parts.resume.forgetHookStatusResume(clear)
    if ('paneKey' in clear) {
      askedPrompts.forget(clear.paneKey)
    }
  })
  const unsubscribeDrop = agentHookServer.subscribeStatusDrop((paneKey) => {
    runtime.parts.resume.forgetHookStatusResume({ paneKey })
    askedPrompts.forget(paneKey)
  })
  observedStatusCapture?.attach(runtime, recordResume, (clear) =>
    runtime.parts.resume.forgetHookStatusResume(clear)
  )
  const stopAgentTurnActivity = installAgentTurnWorktreeActivity(agentHookServer)
  const stopWorktreeChangeCheck = installWindowlessWorktreeChangeCheck({
    getRepos: () => runtime.parts.catalog.listRepos(),
    repoScans: runtime.parts.catalog.repoScans,
    announce: (repoId) => runtime.parts.events.workspaceChanges.notifyWorktreesChanged(repoId)
  })
  return () => {
    stopAgentTurnActivity()
    stopWorktreeChangeCheck()
    unsubscribeEnriched()
    unsubscribeAsked()
    unsubscribeClear()
    unsubscribeDrop()
  }
}

/** Rehydrates browser state and attaches optional desktop browser and appearance ports. */
export function attachSharedRuntimeHostPorts(
  runtime: OrcaRuntimeService,
  options: SharedRuntimeHostAttachmentOptions
): void {
  // Rehydrate before clients attach so restarted runtimes can return their owned pages.
  runtime.parts.browser.rehydrateClientHostedBrowserPages()
  dropUnhostedClientBrowserTabs(runtime)
  options.desktopHost?.attachBrowserHost?.(runtime)
  if (options.desktopHost?.systemAppearance) {
    const { prefersDark, onUpdated } = options.desktopHost.systemAppearance
    runtime.parts.tabs.followSystemAppearance(prefersDark, (changed) => {
      onUpdated(changed)
    })
  }
}

/** Desktop and headless hosts publish artifacts, skills and bots under their own Orca account. */
export function configureSharedCloudServices(
  runtime: OrcaRuntimeService,
  options: { userDataPath: string; isPackaged: boolean; getSettings: () => GlobalSettings }
): void {
  const { userDataPath, isPackaged, getSettings } = options
  runtime.parts.commands.artifacts.setService(
    new ArtifactCloudService(
      userDataPath,
      () => isArtifactSharingEnabled(getSettings()),
      () => runtime.parts.host.publishingServerName()
    )
  )
  runtime.setSkillCloudService(
    new SkillCloudService(userDataPath, () => runtime.parts.host.publishingServerName())
  )
  runtime.parts.bots.setBotShareClient(
    async () =>
      (await import('../bots/sharing/bot-share-client')).BotShareClient.forProfile(userDataPath),
    {
      temporaryRoot: join(userDataPath, 'bot-share-downloads'),
      allowedOrigins: skillPackageDownloadOrigins(!isPackaged),
      requireHttps: isPackaged
    }
  )
}
