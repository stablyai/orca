import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import {
  INTERACTIVE_PICK_AGENTS,
  remembersInteractiveChatPicks
} from '#shared/native-chat/input/native-chat-session-options'
import {
  interactiveChatPicks,
  selectedClaudeAccount
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import {
  createAgentPickerInventorySource,
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from './agent-picker-inventory-source'
import {
  useAppStateView,
  useAppStateViewActive,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import {
  readLocalRuntimeCapabilityObservation,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { readHostAgentLaunchDefaults } from '../../runtime/agent-launch-settings/agent-launch-settings-transport'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { buildRouteInputForStatuses } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { readRuntimeStatusesForView } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { workspaceKindForWorktreeId } from '#shared/agent-launch/contracts/workspace-launch-kind'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { readHostStructuredAgentsForRuntime } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { resolveWorktreeModelDiscoveryRuntime } from '../native-chat/session/options/catalog/native-chat-session-option-discovery'
import { agentPickerListsCliModels } from './agent-launch-picker-cli-model-catalog'
import {
  agentPickerModelCatalogReads,
  readAgentPickerLaunchSupport
} from './agent-launch-picker-host-reads'
import { AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { hostReadsSavedModelCatalogsOnly } from '#shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { withSavedAgentPickerAnswers } from './agent-picker-saved-answers'
import { useCustomChatModels } from './custom-chat-picker'
import {
  useClosedAgentPickerInventory,
  type ClosedAgentPickerReads
} from './use-closed-agent-picker-inventory'
import {
  currentAgentPickerAcquisition,
  observeAgentPickerAcquisition,
  prioritizeAgentPickerCatalog
} from './agent-launch-picker-acquisition'
import {
  agentPickerChoiceSeeds,
  resolveAgentPickerPermissionScope,
  type AgentPickerDefaultSettings
} from '#shared/agent-launch/picker/agent-launch-picker-defaults'
import {
  agentPickerEntriesFromRows,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'

function pickerLaunchCwd(context: { launchCwd?: string | null } | undefined): string | undefined {
  return context?.launchCwd?.trim() || undefined
}

export { useAgentPickerInventoryEntries, type AgentPickerInventorySource }
export function useAgentLaunchPickerInventory(
  worktreeId: string | undefined,
  model: NewTabAgentMenuModel,
  open: boolean,
  selected?: AgentPickerEntry['agent'],
  seedSource?: 'configured' | 'chat',
  closedReads?: ClosedAgentPickerReads
): AgentPickerEntry[] {
  return useAgentPickerInventoryEntries(
    useAgentLaunchPickerInventorySource(worktreeId, model, open, selected, seedSource, closedReads)
  )
}
export function useChatAgentPickerInventory(
  worktreeId: string | undefined,
  model: NewTabAgentMenuModel,
  open: boolean,
  selected: string,
  customAgents: readonly string[],
  pane?: AgentPickerEntry['agent']
) {
  const scope = usePickerScope(
    worktreeId,
    model,
    open,
    pane ?? (isTuiAgent(selected) ? selected : undefined)
  )
  const entries = useAgentPickerInventoryEntries(scope.source)
  const customModels = useCustomChatModels(scope, customAgents, selected)
  return { entries, customModels }
}

export function useAgentLaunchPickerInventorySource(
  worktreeId: string | undefined,
  model: NewTabAgentMenuModel,
  open: boolean,
  selected?: AgentPickerEntry['agent'],
  seedSource?: 'configured' | 'chat',
  closedReads?: ClosedAgentPickerReads
): AgentPickerInventorySource {
  return usePickerScope(worktreeId, model, open, selected, seedSource, closedReads).source
}

function usePickerScope(
  worktreeId: string | undefined,
  model: NewTabAgentMenuModel,
  open: boolean,
  selected?: AgentPickerEntry['agent'],
  seedSource: 'configured' | 'chat' = 'configured',
  closedReads: ClosedAgentPickerReads = false
) {
  const store = useAppStateView()
  const viewActive = useAppStateViewActive()
  const localCapabilities = useAppViewExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilityObservation
  )
  const selectedRef = useRef(selected)
  const context = model.state === 'settled' ? model.pickerContext : undefined
  const state = store.getState()
  const settings = context ? context.settings : state.settings
  const pickerRoute = () =>
    buildRouteInputForStatuses(store.getState(), readRuntimeStatusesForView(store), {
      agent: 'claude',
      workspace: context?.workspace ?? {
        kind: worktreeId ? workspaceKindForWorktreeId(worktreeId) : 'floating',
        ...(worktreeId ? { worktreeId } : {})
      }
    })
  const executionHostId = context?.executionHostId ?? pickerRoute().executionHostId
  const target = structuredAgentSessionTargetForHost(executionHostId)
  const registeredAgents = recomputeOn(
    [useHostStructuredAgentsVersion(), executionHostId, target?.kind, context?.runtimeId],
    () =>
      readHostStructuredAgentsForRuntime(
        executionHostId,
        target?.kind === 'local' ? null : context?.runtimeId
      )
  )
  const repoId = context?.workspace.repoId
  const repo = repoId
    ? (state.repos.find((r) => repoMatchesHostIdentity(r, repoId, executionHostId)) ?? null)
    : null
  const workspaceId = worktreeId ?? context?.workspace.worktreeId
  const selector = workspaceId ? `id:${workspaceId}` : repo ? `path:${repo.path}` : undefined
  const hostId = parseExecutionHostId(executionHostId)?.id
  const worktrees = selectWorktreesByRepo(state)
  const folders = selectFolderWorkspaces(state)
  const matchedWorkspace = useMemo(
    () =>
      workspaceId && hostId
        ? selectWorkspaceByHostTarget(
            { worktreesByRepo: worktrees ?? {}, folderWorkspaces: folders ?? [] },
            hostWorktreeTarget({ id: workspaceId, hostId })
          )
        : undefined,
    [workspaceId, hostId, worktrees, folders]
  )
  const concreteWorkspace = Boolean(matchedWorkspace)
  const permissionScope = useMemo(
    () => resolveAgentPickerPermissionScope(repo, matchedWorkspace, context?.launchCwd),
    [repo, matchedWorkspace, context?.launchCwd]
  )
  const hostCapabilities =
    target?.kind === 'local'
      ? localCapabilities.state === 'known'
        ? localCapabilities.capabilities
        : null
      : pickerRoute().hostCapabilities
  const coherentCatalog =
    hostCapabilities?.includes(AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY) === true
  const draftTarget = useMemo(
    () => ({
      key: JSON.stringify([
        context?.workspace.kind,
        workspaceId,
        context?.workspace.repoId,
        repo?.path,
        context?.launchCwd,
        context?.workspace.executionContext,
        executionHostId
      ]),
      worktreeId: concreteWorkspace ? workspaceId : undefined,
      repoId: repo?.id,
      executionHostId
    }),
    [context, workspaceId, repo?.path, repo?.id, executionHostId, concreteWorkspace]
  )
  // Without a concrete workspace, CLI discovery can only ask this machine, so other hosts keep the seed.
  // SSH discovery has no route yet, so SSH workspaces keep it too.
  const discoveryWorktreeId = draftTarget.worktreeId ?? null
  const ownerRuntime =
    discoveryWorktreeId || target?.kind === 'local'
      ? resolveWorktreeModelDiscoveryRuntime(store.getState(), discoveryWorktreeId)
      : null
  const cliDiscoveryRuntime: RuntimeGitContext | null =
    !ownerRuntime || ownerRuntime.connectionId
      ? null
      : discoveryWorktreeId
        ? ownerRuntime
        : { ...ownerRuntime, worktreePath: repo?.path ?? '' }
  const reads = agentPickerModelCatalogReads({
    target,
    worktree: selector,
    cliDiscoveryRuntime,
    hostCapabilities
  })
  const observesHostCatalog =
    model.state === 'settled' &&
    model.rows.some((r) => isTuiAgent(r.agent) && reads.refreshOnInvalidation({ agent: r.agent }))
  const canDiscoverEfforts = reads.canDiscoverEfforts
  const key = useMemo(
    () =>
      fingerprintString(
        JSON.stringify([
          seedSource,
          context?.key,
          context?.workspace,
          context?.pairingRevision,
          context?.runtimeId,
          ...(observesHostCatalog ? [registeredAgents, coherentCatalog, canDiscoverEfforts] : []),
          worktreeId,
          selector,
          permissionScope,
          executionHostId,
          model.state === 'settled' ? model.rows : [],
          model.state === 'settled' ? model.detection.detectedIds : [],
          model.state === 'settled' ? model.defaultTuiAgent : undefined,
          settings && {
            agentDefaultArgs: settings.agentDefaultArgs,
            agentLaunchChoices: settings.agentLaunchChoices,
            agentPermissionDefault: settings.agentPermissionDefault,
            agentPermissionOverrides: settings.agentPermissionOverrides,
            agentPermissionProjects: settings.agentPermissionProjects,
            agentPermissionFolders: settings.agentPermissionFolders,
            claudeAccount: selectedClaudeAccount(settings),
            chat:
              seedSource === 'chat' &&
              INTERACTIVE_PICK_AGENTS.map((agent) => interactiveChatPicks(settings, agent)),
            nativeChatPermissionMode: settings.nativeChatPermissionMode
          }
        ])
      ),
    [
      seedSource,
      context,
      worktreeId,
      selector,
      executionHostId,
      model,
      settings,
      registeredAgents,
      coherentCatalog,
      canDiscoverEfforts,
      observesHostCatalog,
      permissionScope
    ]
  )
  useLayoutEffect(() => {
    selectedRef.current = selected
    if (open && viewActive && selected) {
      prioritizeAgentPickerCatalog(key)
    }
  }, [key, open, selected, viewActive])
  const build = (defaults: AgentPickerDefaultSettings | null | undefined) =>
    model.state === 'settled'
      ? agentPickerEntriesFromRows(
          model.rows,
          model.detection.detectedIds ?? [],
          (agent) => agentPickerChoiceSeeds(agent, defaults, seedSource, permissionScope),
          getAgentLabel,
          model.defaultTuiAgent
        ).map((entry) => ({
          ...entry,
          coherentCatalog,
          ...((!target && !(cliDiscoveryRuntime && agentPickerListsCliModels(entry))) ||
          !entry.surfaces.length ||
          (registeredAgents &&
            !registeredAgents.some(({ agent }) => agent === entry.agent) &&
            !getAgentSessionOptionLaunchCatalog(entry.agent))
            ? { catalogRead: 'unsupported' as const }
            : {})
        }))
      : []
  // Remote createSupport returns the interactive chat seed, even in a settings picker.
  const needsChatSupport = (entry: AgentPickerEntry) =>
    entry.surfaces.includes('chat') &&
    (!remembersInteractiveChatPicks(entry.agent) || seedSource === 'chat')
  // The open menu reads a paired host's own defaults; closed, the settings it already sent stand in.
  const hostSettingsKnown = context !== undefined && !context.settingsInherited
  const { fallback, closed } = useMemo(
    () => {
      const owned = { ownerKey: key, draftTarget, worktreeId }
      const known = build(settings).map((entry) => ({ ...entry, ...owned }))
      if (target?.kind !== 'environment') {
        return { fallback: known, closed: known }
      }
      const pending = build({}).map((entry) => ({
        ...entry,
        ...owned,
        terminal: {},
        structured: {},
        arguments: undefined,
        defaultsPending: true,
        structuredDefaultsPending: needsChatSupport(entry)
      }))
      return {
        fallback: pending,
        closed: hostSettingsKnown
          ? known.map((entry) => ({ ...entry, structuredDefaultsPending: needsChatSupport(entry) }))
          : pending
      }
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- The semantic key covers rows, detection, target and defaults without restarting for object identity.
    [key, hostSettingsKnown]
  )
  const showsSaved = open || closedReads !== false
  const shown = open || !showsSaved ? fallback : closed
  // A new generation starts from the shared acquisition, or from what the host last answered.
  const source = useMemo(
    () =>
      createAgentPickerInventorySource(
        (open ? currentAgentPickerAcquisition(key) : undefined) ??
          (showsSaved ? withSavedAgentPickerAnswers(shown, executionHostId, selector) : shown)
      ),
    [key, open, showsSaved, shown, executionHostId, selector]
  )
  useClosedAgentPickerInventory({
    reads: viewActive && !open && closedReads,
    source,
    entries: closed,
    selected,
    executionHostId,
    worktree: selector,
    savedOnly: hostReadsSavedModelCatalogsOnly(hostCapabilities),
    listsOnHost: reads.refreshOnInvalidation
  })
  useEffect(() => {
    if (!viewActive || !open || (!target && !cliDiscoveryRuntime) || model.state !== 'settled') {
      return
    }
    const controller = new AbortController()
    return observeAgentPickerAcquisition(
      key,
      withSavedAgentPickerAnswers(fallback, executionHostId, selector),
      {
        settings:
          target?.kind !== 'environment'
            ? undefined
            : async () => {
                const defaults = await readHostAgentLaunchDefaults(
                  {
                    environmentId: target.environmentId,
                    pairingRevision: context?.pairingRevision,
                    ...(context?.runtimeId ? { runtimeId: context.runtimeId } : {})
                  },
                  controller.signal
                ).catch(() => null)
                return defaults
                  ? build(defaults.settings).map((entry) => ({
                      ...entry,
                      defaultsPending: false,
                      // Without a workspace there are no workspace chat seeds to wait for.
                      structuredDefaultsPending:
                        needsChatSupport(entry) &&
                        !defaults.structuredKnown &&
                        selector !== undefined,
                      ownerKey: key,
                      draftTarget,
                      worktreeId
                    }))
                  : undefined
              },
        ...reads,
        subscribeInvalidation: observesHostCatalog ? reads.subscribeInvalidation : undefined,
        support: (entry) =>
          readAgentPickerLaunchSupport(target, selector, entry.agent, pickerLaunchCwd(context))
      },
      { selected: () => selectedRef.current, publish: source.publish }
    )
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only semantic inputs and visibility own observation; selected priority publishes independently after commit.
  }, [key, open, source, viewActive])
  return {
    source,
    executionHostId,
    worktree: selector,
    active: viewActive && open,
    savedOnly: hostReadsSavedModelCatalogsOnly(hostCapabilities)
  }
}
