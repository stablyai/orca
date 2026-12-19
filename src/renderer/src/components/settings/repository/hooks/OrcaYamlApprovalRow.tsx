import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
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
  revokePairedHostOrcaHookTrust,
  reposForPairedHookTrustHost
} from '@/runtime/repo-hooks/remote-orca-hook-trust'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { usePairedHookTrust } from './use-paired-hook-trust'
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
  const { pairedTrustState, refreshTrust, unconfirmed, setUnconfirmed } = usePairedHookTrust(hostId)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
    },
    []
  )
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
  const serverLabel = t('auto.components.repo.repo.icon.d37b4e2641', 'Server')
  const deviceLabel = t('settings.project.secrets.localHost', 'This device')
  const hasServerGrant =
    isPairedHost && pairedTrustState.hostId === hostId && Boolean(pairedTrustState.trust?.[repoId])
  const handleServerRevoke = async (): Promise<void> => {
    setPending(true)
    try {
      await revokePairedHostOrcaHookTrust(hostId, repoId)
    } catch (error) {
      toast.error(
        hasRuntimeRpcErrorCode(error, 'method_not_found')
          ? t(
              'components.settings.RepositoryHooksSection.orcaYamlLegacy',
              'Approval remains active on the server. This server version cannot safely revoke it.'
            )
          : t(
              'components.settings.RepositoryHooksSection.orcaYamlRevokeFailed',
              'Server revocation not confirmed. Check the connection and server version, then retry.'
            )
      )
      setUnconfirmed({ hostId, repoId })
      refreshTrust()
    }
    setPending(false)
  }
  const revokeButton = (scope: string | undefined, revoke: () => void): React.JSX.Element => (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={pending}
      onClick={revoke}
      aria-label={[
        t(
          'components.settings.RepositoryHooksSection.revokeOrcaYamlApprovalAria',
          'Revoke approval of orca.yaml scripts'
        ),
        scope
      ]
        .filter(Boolean)
        .join(' · ')}
    >
      {t('components.settings.RepositoryHooksSection.revokeOrcaYamlApproval', 'Revoke')}
    </Button>
  )
  const scopeApproval = (
    scope: string | undefined,
    approved: boolean,
    canRevoke: boolean,
    revoke: () => void
  ): React.JSX.Element => (
    <span className="inline-flex items-center gap-1">
      <Badge variant={approved ? 'success' : 'warning'}>
        {scope && `${scope} · `}
        {approved
          ? t('components.settings.RepositoryHooksSection.orcaYamlApproved', 'Approved')
          : canRevoke
            ? t(
                'components.settings.RepositoryHooksSection.orcaYamlPartial',
                'Some scripts approved'
              )
            : t(
                'components.settings.RepositoryHooksSection.orcaYamlNeedsApproval',
                'Needs approval'
              )}
      </Badge>
      {canRevoke && revokeButton(scope, revoke)}
    </span>
  )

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
            {scopeApproval(
              isPairedHost ? deviceLabel : undefined,
              desktopApproved,
              Boolean(repoTrust),
              () => appStoreActions.clearOrcaHookTrustForRepo(repoId)
            )}
            {pairedTrustLoading ? (
              <Badge variant="outline">
                {serverLabel} ·{' '}
                {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
              </Badge>
            ) : pairedTrustError ? (
              <Badge variant="warning">
                {serverLabel} · {t('components.integrations.statusUnavailable', 'Unavailable')}
              </Badge>
            ) : isPairedHost ? (
              scopeApproval(
                serverLabel,
                serverApproved,
                hasServerGrant,
                () => void handleServerRevoke()
              )
            ) : null}
            {(pairedTrustLoading || pairedTrustError) &&
              unconfirmed?.hostId === hostId &&
              unconfirmed.repoId === repoId &&
              revokeButton(serverLabel, () => void handleServerRevoke())}
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {pairedTrustError ? (
          <Button type="button" variant="outline" size="xs" onClick={refreshTrust}>
            {t('components.settings.RepositoryHooksSection.orcaYamlRetry', 'Check server again')}
          </Button>
        ) : (
          !(isPairedHost ? serverApproved : desktopApproved) && (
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
          )
        )}
      </div>
    </SearchableSetting>
  )
}
