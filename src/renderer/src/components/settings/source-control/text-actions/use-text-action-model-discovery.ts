import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { discoverRuntimeCommitMessageModels } from '@/runtime/source-control/git/runtime-git-model-discovery'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { resolveWorktreeModelDiscoveryRuntime } from '../../../native-chat/session/options/catalog/native-chat-session-option-discovery'
import { getCommitMessageAgentCapability } from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceExecutionHostIdForRows } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import { normalizeSourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  getDiscoveredModels,
  savedDiscoveredModels,
  withDiscoveredModels
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import type {
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  createTextActionDiscoveryRegistry,
  discoveryEnvironmentId,
  EMPTY_HIDDEN_MODEL_IDS,
  extractOmpHiddenModelIds,
  firstWorktreeId,
  matchesHiddenScope,
  nextTransientOmpHiddenState,
  ompScopeForContext,
  reconcileTrackerScope
} from './text-action-omp-hidden-scope'
import type { CardDiscoveryTracker, TransientOmpHiddenState } from './text-action-omp-hidden-scope'

// One listing per host/scope and agent at a time, however many cards open their picker.
const discoveryRegistry = createTextActionDiscoveryRegistry()
const noopSubscribe = (): (() => void) => () => {}

function readPairingIdentity(envId: string | undefined) {
  return {
    revision: envId ? getRuntimeEnvironmentRevision(envId) : undefined,
    registration: envId ? getRuntimeEnvironmentRegistration(envId) : undefined
  }
}

/** This machine is asked directly; a repository's or remote server's host is asked through one of its worktrees. */
function discoveryContext(
  hostKey: string,
  repoId: string | undefined,
  remoteEnvironmentId?: string,
  trackedWorktreeId?: string | null
): RuntimeGitContext | null {
  const state = useAppStore.getState()
  if (remoteEnvironmentId) {
    const runtimeHostId = toRuntimeExecutionHostId(remoteEnvironmentId)
    const worktreesByRepo = selectWorktreesByRepo(state)
    const remoteRepo = state.repos.find(
      (repo) =>
        getRepoExecutionHostId(repo) === runtimeHostId &&
        (worktreesByRepo[repo.id]?.length ?? 0) > 0
    )
    const worktree = remoteRepo ? worktreesByRepo[remoteRepo.id]?.[0] : undefined
    if (worktree) {
      // Omit desktop prefs so the remote server uses its own agentCmdOverrides (#72122).
      return {
        target: { kind: 'environment', environmentId: remoteEnvironmentId },
        prefs: undefined,
        worktreeId: worktree.id,
        worktreePath: worktree.path ?? ''
      }
    }
    const remoteFolder = selectFolderWorkspaces(state).find(
      (folder) =>
        getFolderWorkspaceExecutionHostIdForRows({
          folderWorkspace: folder,
          projectGroup: state.projectGroups.find((group) => group.id === folder.projectGroupId),
          defaultHostId: LOCAL_EXECUTION_HOST_ID
        }) === runtimeHostId
    )
    if (remoteFolder) {
      return {
        target: { kind: 'environment', environmentId: remoteEnvironmentId },
        prefs: undefined,
        worktreeId: folderWorkspaceKey(remoteFolder.id),
        worktreePath: ''
      }
    }
    return null
  }
  if (hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY) {
    // Text generation validates native and WSL repositories against one local catalog, so a local
    // repo card refreshes that catalog with the same native request as the global card.
    return { target: { kind: 'local' }, prefs: state.settings, worktreeId: null, worktreePath: '' }
  }
  const worktreeId =
    trackedWorktreeId !== undefined
      ? trackedWorktreeId
      : repoId
        ? firstWorktreeId(selectWorktreesByRepo(state)[repoId])
        : null
  return worktreeId ? resolveWorktreeModelDiscoveryRuntime(state, worktreeId) : null
}

const LISTING_RENEW_MS = 60 * 60 * 1000

function listTextModels(
  agent: TuiAgent,
  hostKey: string,
  context: RuntimeGitContext,
  writeSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>,
  allowOmp: boolean,
  canWrite: () => boolean,
  sourceOverride?: SourceControlAiSettings
): Promise<ReadonlySet<string> | null> {
  return discoverRuntimeCommitMessageModels(context, agent)
    .then(async (result) => {
      const settings = useAppStore.getState().settings
      if (!result.success || !result.models.length || (!sourceOverride && !settings)) {
        return null
      }
      const hiddenIds = extractOmpHiddenModelIds(agent, result, allowOmp)
      if (!canWrite()) {
        return hiddenIds
      }
      const source =
        sourceOverride ??
        normalizeSourceControlAiSettings(settings?.sourceControlAi, settings?.commitMessageAi)
      const legacy = sourceOverride ? undefined : settings?.commitMessageAi
      const saved = getDiscoveredModels(source, legacy, hostKey, agent)
      const listedAt = source.discoveredAtByAgentByHost?.[hostKey]?.[agent] ?? 0
      // An unchanged list still renews its listing time, at most hourly, so it keeps bounding generation.
      if (
        JSON.stringify(saved) === JSON.stringify(savedDiscoveredModels(result.models)) &&
        Date.now() - listedAt < LISTING_RENEW_MS
      ) {
        return hiddenIds
      }
      await writeSettings((current) =>
        canWrite() ? withDiscoveredModels(current, agent, result.models, hostKey) : {}
      )
      return hiddenIds
    })
    .catch(() => null)
}

/** Ask the card's host CLI for its text models when a picker opens; the saved list feeds the menu. */
export function useTextActionModelDiscovery(
  hostKey: string,
  repoId: string | undefined,
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>,
  remoteEnvironmentId?: string,
  sourceOverride?: SourceControlAiSettings
) {
  const [listing, setListing] = useState<TuiAgent | null>(null)
  const [hiddenState, setHiddenState] = useState<TransientOmpHiddenState | null>(null)
  const mounted = useRef(true)
  const trackedRepoId =
    repoId && !remoteEnvironmentId && hostKey !== LOCAL_COMMIT_MESSAGE_HOST_KEY ? repoId : null
  const trackedWorktreeId = useAppStoreEntry('worktreesByRepo', trackedRepoId, firstWorktreeId)
  const ompContext = remoteEnvironmentId
    ? null
    : discoveryContext(hostKey, repoId, undefined, trackedRepoId ? trackedWorktreeId : undefined)
  const ompScope = ompScopeForContext(hostKey, repoId, remoteEnvironmentId, ompContext)
  const ompScopeKey = ompScope?.scopeKey ?? null
  const envId = ompScope?.environmentId ?? discoveryEnvironmentId(hostKey, remoteEnvironmentId)
  const subscribeRevs = envId ? onRuntimeEnvironmentRevisionsPublished : noopSubscribe
  const readRev = () => (envId ? getRuntimeEnvironmentRevision(envId) : undefined)
  const readReg = () => (envId ? getRuntimeEnvironmentRegistration(envId) : undefined)
  const pairingRevision = useSyncExternalStore(subscribeRevs, readRev, readRev)
  const pairingRegistration = useSyncExternalStore(subscribeRevs, readReg, readReg)
  const cardScopeKey = JSON.stringify([hostKey, repoId ?? null, remoteEnvironmentId ?? null])
  const scope = { cardScopeKey, ompScopeKey, pairingRevision, pairingRegistration }
  const [prevScope, setPrevScope] = useState(scope)
  const cardChanged =
    prevScope.cardScopeKey !== cardScopeKey ||
    prevScope.pairingRevision !== pairingRevision ||
    prevScope.pairingRegistration !== pairingRegistration
  const scopeChanged = cardChanged || prevScope.ompScopeKey !== ompScopeKey
  const pairing = { revision: pairingRevision, registration: pairingRegistration }
  const activeListing = cardChanged || (scopeChanged && listing === 'omp') ? null : listing
  const activeHidden = matchesHiddenScope(hiddenState, ompScopeKey, pairing) ? hiddenState : null
  if (scopeChanged) {
    setPrevScope(scope)
    setListing(activeListing)
    setHiddenState(activeHidden)
  }
  const trackerRef = useRef<CardDiscoveryTracker>({
    scopeGen: 0,
    ompGen: 0,
    ompPending: null,
    seq: {},
    scope
  })
  const sourceOverrideRef = useRef(sourceOverride)
  useLayoutEffect(() => {
    sourceOverrideRef.current = sourceOverride
  }, [sourceOverride])
  useLayoutEffect(() => {
    const next = { cardScopeKey, ompScopeKey, pairingRevision, pairingRegistration }
    if (reconcileTrackerScope(trackerRef.current, next) !== 'none') {
      discoveryRegistry.retireOmp(trackerRef.current)
    }
  }, [cardScopeKey, ompScopeKey, pairingRevision, pairingRegistration])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const discover = useCallback(
    (agent: TuiAgent) => {
      if (
        !writeSourceControlAiSettings ||
        getCommitMessageAgentCapability(agent)?.modelSource !== 'dynamic'
      ) {
        return
      }
      const tracker = trackerRef.current
      // A repository or remote host with no workspace has nothing to ask through, so it keeps its saved list.
      const context = discoveryContext(hostKey, repoId, remoteEnvironmentId)
      if (!context) {
        if (agent === 'omp') {
          discoveryRegistry.retireOmp(tracker)
          tracker.ompGen += 1
          tracker.seq.omp = (tracker.seq.omp ?? 0) + 1
          setListing((current) => (current === 'omp' ? null : current))
          setHiddenState(null)
        }
        return
      }
      const reqScope = ompScopeForContext(hostKey, repoId, remoteEnvironmentId, context)
      const effectiveEnvId =
        context.target.kind === 'environment' ? context.target.environmentId : envId
      const reqPairing = readPairingIdentity(effectiveEnvId)
      const override = remoteEnvironmentId ? sourceOverrideRef.current : undefined
      const entry = discoveryRegistry.acquire({
        agent,
        hostKey,
        remoteEnvironmentId,
        context,
        pairing: reqPairing,
        allowOmpHiddenScope: reqScope !== null,
        tracker,
        readLivePairing: () => readPairingIdentity(effectiveEnvId),
        run: (canWrite) =>
          listTextModels(
            agent,
            hostKey,
            context,
            writeSourceControlAiSettings,
            reqScope !== null,
            canWrite,
            override
          )
      })
      const { scopeGen, ompGen } = tracker
      const agentSeq = (tracker.seq[agent] ?? 0) + 1
      tracker.seq[agent] = agentSeq
      setListing(agent)
      void entry.promise.then((hiddenIds) => {
        if (
          !mounted.current ||
          tracker.scopeGen !== scopeGen ||
          (agent === 'omp' && tracker.ompGen !== ompGen) ||
          tracker.seq[agent] !== agentSeq
        ) {
          return
        }
        setListing((current) => (current === agent ? null : current))
        if (agent !== 'omp' || tracker.scope.cardScopeKey !== cardScopeKey) {
          return
        }
        const liveContext = discoveryContext(hostKey, repoId, remoteEnvironmentId)
        setHiddenState((current) =>
          nextTransientOmpHiddenState(current, {
            hiddenIds,
            reqScope,
            liveScope: ompScopeForContext(hostKey, repoId, remoteEnvironmentId, liveContext),
            reqPairing,
            livePairing: readPairingIdentity(effectiveEnvId)
          })
        )
      })
    },
    [hostKey, repoId, writeSourceControlAiSettings, remoteEnvironmentId, envId, cardScopeKey]
  )
  const hiddenOmpModelIds = activeHidden ? activeHidden.ids : EMPTY_HIDDEN_MODEL_IDS
  return { listing: activeListing, discover, hiddenOmpModelIds }
}
