import { useEffect, useMemo } from 'react'
import { filterAvailableTaskProviders } from '../../../../../shared/work-items/task-providers'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getMrStateFilters, getSmartWorkspaceNameModes } from './smart-workspace-localized-options'
import {
  SEARCH_DEBOUNCE_MS,
  type NormalizedWorkItemSourceSearchProps
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import {
  canUseGitLabSmartSource,
  canUseGiteaSmartSource
} from './smart-workspace-provider-availability'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { useJiraSourceConnection } from './use-jira-source-connection'
import type { useWorkItemSourceState } from './use-work-item-source-state'
import { useTranslate } from '../../../i18n/use-translate'

type FieldState = ReturnType<typeof useWorkItemSourceState>

/**
 * Last known `glab` availability per preflight context. The preflight status is one app-wide slot:
 * opening the composer for a different host/workspace context invalidates it until the async probe
 * returns, which hid the GitLab source on some opens and showed it on others. Remembering the last
 * answer per context keeps GitLab steady while a fresh probe runs.
 */
const lastKnownGlabByContext = new Map<string, boolean>()

export function resolveLocalGitlabAvailable(args: {
  preflightStatusCurrent: boolean
  glabInstalled: boolean | undefined
  contextKey: string
  lastKnown: ReadonlyMap<string, boolean>
}): boolean {
  if (args.preflightStatusCurrent && args.glabInstalled !== undefined) {
    return args.glabInstalled
  }
  return args.lastKnown.get(args.contextKey) === true
}

export function useSmartWorkspaceFieldAvailability({
  props,
  state,
  repoBackedSearchTargets,
  preflightStatus,
  preflightStatusChecked,
  preflightStatusContextKey,
  expectedPreflightContextKey,
  refreshPreflightStatus,
  linearStatus,
  linearStatusChecked,
  linearStatusPending,
  checkLinearConnection,
  jiraConnection
}: {
  props: NormalizedWorkItemSourceSearchProps
  state: FieldState
  repoBackedSearchTargets: {
    gitlabSourceContext: { hostId?: ExecutionHostId | null } | null
    repo: { id: string; gitRemoteIdentity?: { remoteUrl: string } | null }
  }[]
  preflightStatus: { glab?: { installed?: boolean } } | null
  preflightStatusChecked: boolean
  preflightStatusContextKey: string | null
  expectedPreflightContextKey: string
  refreshPreflightStatus: () => Promise<void>
  linearStatus: { connected?: boolean }
  linearStatusChecked: boolean
  /** The searched host's Linear status is still loading. */
  linearStatusPending: boolean
  checkLinearConnection: () => Promise<void>
  jiraConnection: ReturnType<typeof useJiraSourceConnection>
}) {
  const t = useTranslate()
  const { disabled, textOnly, repoBackedSourcesDisabled, branchesEnabled, value } = props
  const { mode: storedMode, setMode, setDebouncedQuery } = state
  const preflightStatusCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const glabInstalled = preflightStatusCurrent ? preflightStatus?.glab?.installed : undefined
  useEffect(() => {
    if (glabInstalled !== undefined) {
      lastKnownGlabByContext.set(expectedPreflightContextKey, glabInstalled)
    }
  }, [expectedPreflightContextKey, glabInstalled])
  const localGitlabAvailable = resolveLocalGitlabAvailable({
    preflightStatusCurrent,
    glabInstalled,
    contextKey: expectedPreflightContextKey,
    lastKnown: lastKnownGlabByContext
  })
  const gitlabSourceAvailable = repoBackedSearchTargets.some((target) =>
    canUseGitLabSmartSource({
      localGitlabAvailable,
      repoBackedSourcesDisabled,
      sourceHostId: target.gitlabSourceContext?.hostId
    })
  )
  const giteaServers = useAppStoreKey('giteaStatus', (status) =>
    status?.connected ? status.servers : undefined
  )
  const giteaStatusLoaded = useAppStoreKey('giteaStatusLoaded')
  const refreshGiteaStatus = appStoreActions.refreshGiteaStatus
  useEffect(() => {
    if (props.giteaEnabled && !giteaStatusLoaded && !disabled && !textOnly) {
      void refreshGiteaStatus()
    }
  }, [disabled, giteaStatusLoaded, props.giteaEnabled, refreshGiteaStatus, textOnly])
  const giteaSearchRepoIdsKey = JSON.stringify(
    props.giteaEnabled === true
      ? repoBackedSearchTargets
          .filter((target) =>
            canUseGiteaSmartSource({
              remoteUrl: target.repo.gitRemoteIdentity?.remoteUrl,
              giteaServerBaseUrls: giteaServers?.map((server) => server.baseUrl) ?? [],
              repoBackedSourcesDisabled,
              sourceHostId: target.gitlabSourceContext?.hostId
            })
          )
          .map((target) => target.repo.id)
      : []
  )
  // Keyed by content so the Gitea search effect only re-runs when the searched repos change.
  const giteaSearchRepoIds = useMemo<string[]>(
    () => JSON.parse(giteaSearchRepoIdsKey),
    [giteaSearchRepoIdsKey]
  )
  const giteaSourceAvailable = giteaSearchRepoIds.length > 0
  const availableTaskProviders = useMemo(
    () =>
      filterAvailableTaskProviders(['github', 'gitlab', 'linear'], {
        gitlabInstalled: gitlabSourceAvailable,
        linearConnected: linearStatus.connected === true
      }),
    [gitlabSourceAvailable, linearStatus.connected]
  )
  const linearAvailable = availableTaskProviders.includes('linear')
  const availableModes = getSmartWorkspaceNameModes(t).filter((item) => {
    if (textOnly) {
      return item.id === 'text'
    }
    if (item.id === 'github') {
      return !repoBackedSourcesDisabled
    }
    if (item.id === 'gitlab') {
      return gitlabSourceAvailable
    }
    if (item.id === 'gitea') {
      return giteaSourceAvailable
    }
    if (item.id === 'linear') {
      return linearAvailable
    }
    if (item.id === 'jira') {
      return (
        jiraConnection.status?.connected === true ||
        jiraConnection.failed ||
        (storedMode === 'jira' && !jiraConnection.loaded && props.jiraSourceContext !== null)
      )
    }
    if (item.id === 'branches') {
      return branchesEnabled && !repoBackedSourcesDisabled
    }
    return item.id !== 'text' || props.typedTextEnabled === true
  })
  // Why: an unknown status is not a disconnect; keep a chosen Linear tab until it settles.
  const mode =
    availableModes.some((item) => item.id === storedMode) ||
    (storedMode === 'linear' && linearStatusPending && !textOnly) ||
    (storedMode === 'gitlab' && !preflightStatusCurrent && !textOnly && !repoBackedSourcesDisabled)
      ? storedMode
      : (availableModes[0]?.id ?? 'text')
  useEffect(() => {
    if (storedMode !== mode) {
      setMode(mode)
    }
  }, [storedMode, setMode, mode])
  const mrStateFilters = getMrStateFilters(t)

  useEffect(() => {
    if (disabled || textOnly) {
      return
    }
    if (!preflightStatusChecked || !preflightStatusCurrent) {
      void refreshPreflightStatus()
    }
    if (!linearStatusChecked) {
      void checkLinearConnection()
    }
  }, [
    checkLinearConnection,
    disabled,
    linearStatusChecked,
    preflightStatusChecked,
    preflightStatusCurrent,
    refreshPreflightStatus,
    textOnly
  ])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(value), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [setDebouncedQuery, value])

  return {
    mode,
    gitlabSourceAvailable,
    giteaSourceAvailable,
    giteaSearchRepoIds,
    linearAvailable,
    availableModes,
    mrStateFilters
  }
}
