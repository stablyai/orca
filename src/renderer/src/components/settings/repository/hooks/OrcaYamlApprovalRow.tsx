import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { reviewOrcaYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import {
  isDesktopHookRepoTrusted,
  showOrcaYamlReviewInspectionError
} from '@/runtime/repo-hooks/hook-script-confirmation'
import {
  isPairedRuntimeHostId,
  readPairedHostOrcaHookTrust,
  reposForPairedHookTrustHost,
  subscribePairedHostOrcaHookTrust
} from '@/runtime/repo-hooks/remote-orca-hook-trust'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { appStoreActions } from '@/store/actions'

type OrcaYamlApprovalRowProps = {
  repoId: string
  hostId: ExecutionHostId
  hasSharedSetup: boolean
  forceVisible?: boolean
}

export async function requestSettingsOrcaYamlApproval(
  repoId: string,
  scriptKind: 'setup' | 'archive',
  hostId: ExecutionHostId,
  signal: AbortSignal,
  onSettled: () => void,
  getState: () => ReturnType<typeof useAppStore.getState> = useAppStore.getState
): Promise<void> {
  try {
    const result = await reviewOrcaYamlApproval(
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
      showOrcaYamlReviewInspectionError()
    }
  } catch (error) {
    if (!signal.aborted) {
      console.error('Failed to review orca.yaml approval:', error)
      showOrcaYamlReviewInspectionError()
    }
  } finally {
    if (!signal.aborted) {
      onSettled()
    }
  }
}

export function OrcaYamlApprovalRow({
  repoId,
  hostId,
  hasSharedSetup,
  forceVisible = false
}: OrcaYamlApprovalRowProps): React.JSX.Element {
  const t = useTranslate()
  const isPairedHost = isPairedRuntimeHostId(hostId)
  const [pending, setPending] = useState(false)
  const [trustRefresh, setTrustRefresh] = useState(0)
  const [unconfirmedRevoke, setUnconfirmedRevoke] = useState<{
    hostId: ExecutionHostId
    repoId: string
  } | null>(null)
  const [pairedTrustState, setPairedTrustState] = useState<{
    hostId: ExecutionHostId
    trust: PersistedTrustedOrcaHooks | null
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
    const applyTrust = (trust: PersistedTrustedOrcaHooks): void => {
      revision += 1
      status = 'ready'
      setPairedTrustState({ hostId, trust, status: 'ready' })
      setUnconfirmedRevoke(null)
    }
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      if (!controller.signal.aborted) {
        applyTrust(trust)
      }
    })
    const loadTrust = (): void => {
      const readRevision = revision
      status = 'loading'
      void readPairedHostOrcaHookTrust(hostId, {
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
  }, [hostId, isPairedHost, trustRefresh])
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const repoTrust = useAppStoreEntry('trustedOrcaHooks', repoId)
  const pairedTrustLoading =
    isPairedHost && (pairedTrustState.hostId !== hostId || pairedTrustState.status === 'loading')
  const pairedTrustError =
    isPairedHost && pairedTrustState.hostId === hostId && pairedTrustState.status === 'error'
  // Why 'archive': folders require repo-wide trust for archive scripts, matching delete checks.
  const desktopApproved = isDesktopHookRepoTrusted(
    { repos, projectGroups, trustedOrcaHooks: repoTrust ? { [repoId]: repoTrust } : {} },
    repoId,
    'workspace',
    'archive',
    hostId
  )
  const serverApproved =
    isPairedHost &&
    pairedTrustState.hostId === hostId &&
    pairedTrustState.trust !== null &&
    isDesktopHookRepoTrusted(
      {
        repos: [...reposForPairedHookTrustHost(repos, hostId)],
        projectGroups,
        trustedOrcaHooks: pairedTrustState.trust
      },
      repoId,
      'workspace',
      'archive',
      hostId
    )
  const approvalBadge = (approved: boolean, scope?: string): React.JSX.Element => (
    <Badge variant={approved ? 'success' : 'warning'}>
      {scope && `${scope} · `}
      {approved
        ? t('components.settings.RepositoryHooksSection.orcaYamlApproved', 'Approved')
        : t('components.settings.RepositoryHooksSection.orcaYamlNeedsApproval', 'Needs approval')}
    </Badge>
  )
  const retryRevoke = unconfirmedRevoke?.hostId === hostId && unconfirmedRevoke.repoId === repoId
  const handleRevoke = (): void => {
    if (pairedTrustLoading || pairedTrustError) {
      setUnconfirmedRevoke({ hostId, repoId })
    }
    appStoreActions.clearOrcaHookTrustForRepo(repoId, hostId, {
      onSyncError: () => {
        setPairedTrustState((current) =>
          current.hostId === hostId ? { hostId, trust: null, status: 'error' } : current
        )
        setUnconfirmedRevoke({ hostId, repoId })
        setTrustRefresh((revision) => revision + 1)
      }
    })
  }
  const serverLabel = t('auto.components.repo.repo.icon.d37b4e2641', 'Server')

  const title = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalTitle',
    'orca.yaml scripts'
  )
  const description = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalDescription',
    'Approve shared repository scripts to run without prompting.'
  )

  const handleApprove = (): void => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void requestSettingsOrcaYamlApproval(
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
          { key: 'auto.components.settings.repository.search.603c68b68c', fallback: 'orca.yaml' },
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
            {approvalBadge(
              desktopApproved,
              isPairedHost ? t('settings.project.secrets.localHost', 'This device') : undefined
            )}
            {pairedTrustLoading ? (
              <Badge variant="outline">
                {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
              </Badge>
            ) : pairedTrustError ? (
              <Badge variant="warning">
                {serverLabel} · {t('components.integrations.statusUnavailable', 'Unavailable')}
              </Badge>
            ) : isPairedHost ? (
              approvalBadge(serverApproved, serverLabel)
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {(desktopApproved || serverApproved || retryRevoke) && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={handleRevoke}
            aria-label={t(
              'components.settings.RepositoryHooksSection.revokeOrcaYamlApprovalAria',
              'Revoke approval of orca.yaml scripts'
            )}
          >
            {t('components.settings.RepositoryHooksSection.revokeOrcaYamlApproval', 'Revoke')}
          </Button>
        )}
        {!retryRevoke && !(isPairedHost ? serverApproved : desktopApproved) && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending || pairedTrustLoading}
            onClick={handleApprove}
            aria-label={t(
              'components.settings.RepositoryHooksSection.approveOrcaYamlAria',
              'Approve orca.yaml scripts'
            )}
          >
            {t('components.settings.RepositoryHooksSection.approveOrcaYaml', 'Approve')}
          </Button>
        )}
      </div>
    </SearchableSetting>
  )
}
