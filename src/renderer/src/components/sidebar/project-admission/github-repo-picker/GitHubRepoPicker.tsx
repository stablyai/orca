import React, { useCallback, useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useTranslate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { GITHUB_LIST_REPOS_RUNTIME_CAPABILITY } from '../../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type {
  GitHubAccessibleRepo,
  GitHubListReposErrorType,
  GitHubListReposResult
} from '../../../../../../shared/github/repositories/accessible-repos'
import { GitHubRepoPickerView, type GitHubRepoPickerState } from './GitHubRepoPickerView'

type RawRepoListState =
  | { status: 'loading' }
  | { status: 'ready'; repos: GitHubAccessibleRepo[]; truncated: boolean }
  | { status: 'auth_required' }
  | { status: 'rpc_error'; type: GitHubListReposErrorType; detail?: string }
  | { status: 'transport_error'; detail: string }

function formatRepoListError(
  state: Extract<RawRepoListState, { status: 'rpc_error' | 'transport_error' }>,
  t: ReturnType<typeof useTranslate>
): string {
  if (state.status === 'transport_error') {
    return t(
      'auto.components.sidebar.AddRepoSteps.githubRepoErrorUnknownWithDetail',
      'Failed to list repositories: {{detail}}',
      { detail: state.detail }
    )
  }
  switch (state.type) {
    case 'gh_not_installed':
      return t(
        'auto.components.sidebar.AddRepoSteps.githubRepoErrorGhNotInstalled',
        'GitHub CLI (gh) is not installed on this host.'
      )
    case 'invalid_response':
      return t(
        'auto.components.sidebar.AddRepoSteps.githubRepoErrorInvalidResponse',
        'Unexpected GitHub response.'
      )
    case 'rate_limited':
      return t(
        'auto.components.sidebar.AddRepoSteps.githubRepoErrorRateLimited',
        'GitHub rate limit hit. Try again in a few minutes.'
      )
    case 'network_error':
      return t(
        'auto.components.sidebar.AddRepoSteps.githubRepoErrorNetwork',
        'Network error — check your connection.'
      )
    default:
      return state.detail
        ? t(
            'auto.components.sidebar.AddRepoSteps.githubRepoErrorUnknownWithDetail',
            'Failed to list repositories: {{detail}}',
            { detail: state.detail }
          )
        : t(
            'auto.components.sidebar.AddRepoSteps.githubRepoErrorUnknown',
            'Failed to list repositories.'
          )
  }
}

/** Null hides the picker: an older host that cannot list repositories. */
function useGitHubRepoList(environmentId: string | null): {
  state: RawRepoListState | null
  refresh: () => void
} {
  const advertised = useRuntimeHostStatusSelector(
    environmentId,
    (entry) =>
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        GITHUB_LIST_REPOS_RUNTIME_CAPABILITY
      ) === true
  )
  // This app's own runtime always has the method.
  const supported = environmentId ? advertised : true
  const [state, setState] = useState<RawRepoListState | null>(null)
  const [reloadCount, setReloadCount] = useState(0)
  const refresh = useCallback(() => {
    setReloadCount((count) => count + 1)
  }, [])

  useEffect(() => {
    if (!supported) {
      setState(null)
      return
    }
    let current = true
    setState({ status: 'loading' })
    const target = environmentId
      ? ({ kind: 'environment', environmentId } as const)
      : ({ kind: 'local' } as const)
    callRuntimeRpc<GitHubListReposResult>(target, 'github.listRepos', {}, { timeoutMs: 60_000 })
      .then((result) => {
        if (!current) {
          return
        }
        if (result.ok) {
          setState({ status: 'ready', repos: result.repos, truncated: result.truncated })
        } else if (result.error.type === 'auth_required') {
          setState({ status: 'auth_required' })
        } else {
          setState({
            status: 'rpc_error',
            type: result.error.type,
            detail: result.error.detail
          })
        }
      })
      .catch((error: unknown) => {
        if (!current) {
          return
        }
        setState(
          hasRuntimeRpcErrorCode(error, 'method_not_found')
            ? null
            : { status: 'transport_error', detail: extractIpcErrorMessage(error, String(error)) }
        )
      })
    return () => {
      current = false
    }
  }, [environmentId, supported, reloadCount])

  return { state, refresh }
}

export function GitHubRepoPicker({
  runtimeEnvironmentId,
  hostLabel,
  selectedUrl,
  disabled,
  onPick
}: {
  runtimeEnvironmentId: string | null
  hostLabel: string | null
  selectedUrl: string
  disabled?: boolean
  onPick: (repo: GitHubAccessibleRepo) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { state, refresh } = useGitHubRepoList(runtimeEnvironmentId)
  if (!state) {
    return null
  }
  const viewState: GitHubRepoPickerState =
    state.status === 'rpc_error' || state.status === 'transport_error'
      ? { status: 'error', message: formatRepoListError(state, t) }
      : state
  return (
    <GitHubRepoPickerView
      state={viewState}
      hostLabel={hostLabel ?? t('bots.github.ghSignedOut.thisComputer', 'this computer')}
      selectedUrl={selectedUrl}
      disabled={disabled}
      onPick={onPick}
      onRefresh={refresh}
    />
  )
}
