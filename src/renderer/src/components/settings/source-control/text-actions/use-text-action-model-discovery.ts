import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { discoverRuntimeCommitMessageModels } from '@/runtime/source-control/git/runtime-git-model-discovery'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { resolveWorktreeModelDiscoveryRuntime } from '../../../native-chat/session/options/catalog/native-chat-session-option-discovery'
import { getCommitMessageAgentCapability } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceExecutionHostIdForRows } from '#shared/sidebar-list/hosts/host-filtering'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '#shared/source-control/ai/generation/commit-message-host-key'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import {
  getDiscoveredModels,
  savedDiscoveredModels,
  withDiscoveredModels
} from '#shared/source-control/ai/settings/source-control-ai-model-selection'
import type {
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { textActionModelDiscoveryPendingKey } from './text-action-model-discovery-key'

// One listing per host and agent at a time, however many cards open their picker.
const pending = new Map<string, Promise<ReadonlySet<string>>>()
const NO_HIDDEN_MODELS: ReadonlySet<string> = new Set()

/** This machine is asked directly; a repository's or remote server's host is asked through one of its worktrees. */
function discoveryContext(
  hostKey: string,
  repoId: string | undefined,
  remoteEnvironmentId: string | undefined,
  repoHostId: ExecutionHostId | undefined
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
  if (!repoId || !repoHostId) {
    return null
  }
  // Another host can register the same repo id, so only this host's worktree may answer.
  const match = worktreeHostMatchOptions(state, repoId, repoHostId)
  const worktree = selectWorktreesByRepo(state)[repoId]?.find((candidate) =>
    worktreeMatchesHost(candidate, repoHostId, match)
  )
  return worktree ? resolveWorktreeModelDiscoveryRuntime(state, worktree.id) : null
}

const LISTING_RENEW_MS = 60 * 60 * 1000

function listTextModels(
  agent: TuiAgent,
  hostKey: string,
  context: RuntimeGitContext,
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>,
  sourceOverride?: SourceControlAiSettings
): Promise<ReadonlySet<string>> {
  return discoverRuntimeCommitMessageModels(context, agent, { forTextGeneration: true })
    .then(async (result) => {
      const settings = useAppStore.getState().settings
      if (!result.success || !result.models.length || (!sourceOverride && !settings)) {
        return NO_HIDDEN_MODELS
      }
      const hidden = new Set(result.models.filter((model) => model.hidden).map((model) => model.id))
      const source =
        sourceOverride ??
        normalizeSourceControlAiSettings(settings?.sourceControlAi, settings?.commitMessageAi)
      const saved = getDiscoveredModels(
        source,
        sourceOverride ? undefined : settings?.commitMessageAi,
        hostKey,
        agent
      )
      const listedAt = source.discoveredAtByAgentByHost?.[hostKey]?.[agent] ?? 0
      // An unchanged list still renews its listing time, at most hourly, so it keeps bounding generation.
      if (
        JSON.stringify(saved) === JSON.stringify(savedDiscoveredModels(result.models)) &&
        Date.now() - listedAt < LISTING_RENEW_MS
      ) {
        return hidden
      }
      await writeSourceControlAiSettings((current) =>
        withDiscoveredModels(current, agent, result.models, hostKey)
      )
      return hidden
    })
    .catch(() => NO_HIDDEN_MODELS)
}

/** Ask the card's host CLI for its text models when a picker opens; the saved list feeds the menu. */
export function useTextActionModelDiscovery(
  hostKey: string,
  repoId: string | undefined,
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>,
  remoteEnvironmentId?: string,
  sourceOverride?: SourceControlAiSettings,
  catalog: 'this-device' | 'host' = 'this-device',
  repoHostId?: ExecutionHostId
): {
  listing: TuiAgent | null
  hiddenOmpModelIds: ReadonlySet<string>
  discover: (agent: TuiAgent) => void
} {
  const [listing, setListing] = useState<TuiAgent | null>(null)
  const [hiddenOmpModelIds, setHiddenOmpModelIds] = useState(NO_HIDDEN_MODELS)
  // The listing reads this user's own OMP scope; a repository or another host can have a different one.
  const usesOwnOmpScope =
    hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY && !repoId && !remoteEnvironmentId
  const mounted = useRef(true)
  const sourceOverrideRef = useRef(sourceOverride)
  useLayoutEffect(() => {
    sourceOverrideRef.current = sourceOverride
  }, [sourceOverride])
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
      const pairingRevision = remoteEnvironmentId
        ? getRuntimeEnvironmentRevision(remoteEnvironmentId)
        : undefined
      const key = textActionModelDiscoveryPendingKey({
        hostKey,
        remoteEnvironmentId,
        pairingRevision,
        agent,
        catalog
      })
      let run = pending.get(key)
      if (!run) {
        // A repository or remote host with no workspace has nothing to ask through, so it keeps its saved list.
        const context = discoveryContext(hostKey, repoId, remoteEnvironmentId, repoHostId)
        if (!context) {
          return
        }
        run = listTextModels(
          agent,
          hostKey,
          context,
          writeSourceControlAiSettings,
          remoteEnvironmentId ? sourceOverrideRef.current : undefined
        ).finally(() => pending.delete(key))
        pending.set(key, run)
      }
      setListing(agent)
      void run.then((hidden) => {
        if (mounted.current) {
          setListing((current) => (current === agent ? null : current))
          if (agent === 'omp' && usesOwnOmpScope) {
            setHiddenOmpModelIds(hidden)
          }
        }
      })
    },
    [
      hostKey,
      repoId,
      repoHostId,
      writeSourceControlAiSettings,
      remoteEnvironmentId,
      catalog,
      usesOwnOmpScope
    ]
  )
  return {
    listing,
    hiddenOmpModelIds: usesOwnOmpScope ? hiddenOmpModelIds : NO_HIDDEN_MODELS,
    discover
  }
}
