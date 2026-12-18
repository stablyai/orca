import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { reviewTopoYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import {
  isDesktopHookRepoTrusted,
  showTopoYamlReviewInspectionError
} from '@/runtime/repo-hooks/hook-script-confirmation'
import {
  isPairedRuntimeHostId,
  readPairedHostTopoHookTrust,
  reposForPairedHookTrustHost,
  subscribePairedHostTopoHookTrust
} from '@/runtime/repo-hooks/remote-topo-hook-trust'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedTrustedTopoHooks } from '../../../../../../shared/workspace-setup/topo-yaml-hook-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { appStoreActions } from '@/store/actions'

type TopoYamlApprovalRowProps = {
  repoId: string
  hostId: ExecutionHostId
  hasSharedSetup: boolean
  forceVisible?: boolean
}

export async function requestSettingsTopoYamlApproval(
  repoId: string,
  scriptKind: 'setup' | 'archive',
  hostId: ExecutionHostId,
  signal: AbortSignal,
  onSettled: () => void,
  getState: () => ReturnType<typeof useAppStore.getState> = useAppStore.getState
): Promise<void> {
  try {
    const result = await reviewTopoYamlApproval(
      getState,
      repoId,
      scriptKind,
      hostId,
      'settings',
      undefined,
      signal
    )
    if (
      !signal.aborted &&
      result.decision === 'skip' &&
      result.skipReason === 'inspection-failed'
    ) {
      showTopoYamlReviewInspectionError()
    }
  } catch (error) {
    if (!signal.aborted) {
      console.error('Failed to review topo.yaml approval:', error)
      showTopoYamlReviewInspectionError()
    }
  } finally {
    if (!signal.aborted) {
      onSettled()
    }
  }
}

export function TopoYamlApprovalRow({
  repoId,
  hostId,
  hasSharedSetup,
  forceVisible = false
}: TopoYamlApprovalRowProps): React.JSX.Element {
  const t = useTranslate()
  const isPairedHost = isPairedRuntimeHostId(hostId)
  const [pending, setPending] = useState(false)
  const [pairedTrustState, setPairedTrustState] = useState<{
    hostId: ExecutionHostId
    trust: PersistedTrustedTopoHooks | null
    status: 'loading' | 'ready' | 'error'
  }>({ hostId, trust: null, status: isPairedHost ? 'loading' : 'ready' })
  const abortRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
    },
    []
  )
  useEffect(() => {
    if (!isPairedHost) {
      return
    }
    const controller = new AbortController()
    let revision = 0
    let status: 'loading' | 'ready' | 'error' = 'loading'
    const applyTrust = (trust: PersistedTrustedTopoHooks): void => {
      revision += 1
      status = 'ready'
      setPairedTrustState({ hostId, trust, status: 'ready' })
    }
    const unsubscribe = subscribePairedHostTopoHookTrust(hostId, (trust) => {
      if (!controller.signal.aborted) {
        applyTrust(trust)
      }
    })
    const loadTrust = (): void => {
      const readRevision = revision
      status = 'loading'
      void readPairedHostTopoHookTrust(hostId, {
        signal: controller.signal,
        background: true
      }).then(
        (trust) => {
          if (!controller.signal.aborted && revision === readRevision) {
            applyTrust(trust ?? {})
          }
        },
        () => {
          if (!controller.signal.aborted && revision === readRevision) {
            status = 'error'
            setPairedTrustState({ hostId, trust: null, status: 'error' })
          }
        }
      )
    }
    loadTrust()
    const retryOnFocus = (): void => {
      if (!controller.signal.aborted && status === 'error') {
        loadTrust()
      }
    }
    window.addEventListener('focus', retryOnFocus)
    return () => {
      controller.abort()
      unsubscribe()
      window.removeEventListener('focus', retryOnFocus)
    }
  }, [hostId, isPairedHost])
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const repoTrust = useAppStoreEntry('trustedTopoHooks', repoId)
  const pairedTrustLoading =
    isPairedHost && (pairedTrustState.hostId !== hostId || pairedTrustState.status === 'loading')
  const pairedTrustError =
    isPairedHost && pairedTrustState.hostId === hostId && pairedTrustState.status === 'error'
  // Why 'archive': folders require repo-wide trust for archive scripts, matching delete checks.
  const isApproved = useMemo(() => {
    const trustedTopoHooks: PersistedTrustedTopoHooks = isPairedHost
      ? pairedTrustState.hostId === hostId && pairedTrustState.trust
        ? pairedTrustState.trust
        : {}
      : repoTrust
        ? { [repoId]: repoTrust }
        : {}
    const trustRepos = isPairedHost ? [...reposForPairedHookTrustHost(repos, hostId)] : repos
    return isDesktopHookRepoTrusted(
      { repos: trustRepos, projectGroups, trustedTopoHooks },
      repoId,
      'workspace',
      'archive',
      hostId
    )
  }, [repos, projectGroups, isPairedHost, pairedTrustState, repoTrust, repoId, hostId])
  const clearTopoHookTrustForRepo = appStoreActions.clearTopoHookTrustForRepo

  const title = t(
    'components.settings.RepositoryHooksSection.topoYamlApprovalTitle',
    'topo.yaml scripts'
  )
  const description = t(
    'components.settings.RepositoryHooksSection.topoYamlApprovalDescription',
    'Approve shared repository scripts to run without prompting.'
  )

  const handleApprove = (): void => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void requestSettingsTopoYamlApproval(
      repoId,
      hasSharedSetup ? 'setup' : 'archive',
      hostId,
      controller.signal,
      () => {
        if (abortRef.current === controller) {
          abortRef.current = null
          setPending(false)
        }
      }
    )
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      className="py-4"
      forceVisible={forceVisible}
      keywords={searchKeywords(
        [
          { key: 'auto.components.settings.repository.search.603c68b68c', fallback: 'topo.yaml' },
          {
            key: 'components.settings.RepositoryHooksSection.keywordApprove',
            fallback: 'approve'
          },
          {
            key: 'components.settings.RepositoryHooksSection.keywordApproval',
            fallback: 'approval'
          },
          { key: 'components.settings.RepositoryHooksSection.keywordTrust', fallback: 'trust' },
          { key: 'components.settings.RepositoryHooksSection.keywordRevoke', fallback: 'revoke' },
          {
            key: 'auto.components.settings.repository.search.8655e3387b',
            fallback: 'hooks',
            aliases: ['scripts']
          }
        ],
        t
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-sm font-semibold">{title}</h5>
            {pairedTrustLoading ? (
              <Badge variant="outline">
                {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
              </Badge>
            ) : pairedTrustError ? null : isApproved ? (
              <Badge variant="success">
                {t('components.settings.RepositoryHooksSection.topoYamlApproved', 'Approved')}
              </Badge>
            ) : (
              <Badge variant="warning">
                {t(
                  'components.settings.RepositoryHooksSection.topoYamlNeedsApproval',
                  'Needs approval'
                )}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {isApproved ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => clearTopoHookTrustForRepo(repoId, hostId)}
            aria-label={t(
              'components.settings.RepositoryHooksSection.revokeTopoYamlApprovalAria',
              'Revoke approval of topo.yaml scripts'
            )}
          >
            {t('components.settings.RepositoryHooksSection.revokeTopoYamlApproval', 'Revoke')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending || pairedTrustLoading}
            onClick={handleApprove}
            aria-label={t(
              'components.settings.RepositoryHooksSection.approveTopoYamlAria',
              'Approve topo.yaml scripts'
            )}
          >
            {t('components.settings.RepositoryHooksSection.approveTopoYaml', 'Approve')}
          </Button>
        )}
      </div>
    </SearchableSetting>
  )
}
