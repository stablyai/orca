import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { reviewOrcaYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { showOrcaYamlReviewInspectionError } from '@/runtime/repo-hooks/hook-script-confirmation'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SetupTrustPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { appStoreActions } from '@/store/actions'
import {
  type OrcaYamlApprovalState,
  useOrcaYamlApprovalState
} from './use-orca-yaml-approval-state'

type OrcaYamlApprovalRowProps = {
  repoId: string
  hostId: ExecutionHostId
  hasSharedScript?: boolean
  hasSharedSetup: boolean
  hasSharedArchive?: boolean
  currentSetupContentHash?: string | null
  setupTrustPolicy?: SetupTrustPolicy
  showSetupTrustPolicyToggle?: boolean
  onSetupTrustPolicyChange?: (policy: SetupTrustPolicy) => void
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
  hasSharedScript = true,
  hasSharedSetup,
  hasSharedArchive = false,
  currentSetupContentHash = null,
  setupTrustPolicy = 'always',
  showSetupTrustPolicyToggle = false,
  onSetupTrustPolicyChange,
  forceVisible = false
}: OrcaYamlApprovalRowProps): React.JSX.Element | null {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      abortRef.current?.abort()
      abortRef.current = null
    },
    []
  )
  const {
    isPairedHost,
    pairedTrustLoading,
    pairedTrustError,
    retryPairedTrust,
    approvalKind,
    isApproved,
    hasPartialApproval,
    repoWideApproved,
    refreshDesktopResidue
  } = useOrcaYamlApprovalState(repoId, hostId, {
    setupTrustPolicy,
    hasSharedSetup,
    currentSetupContentHash
  })
  const clearOrcaHookTrustForRepo = appStoreActions.clearOrcaHookTrustForRepo

  if (!hasSharedScript && approvalKind === 'none' && setupTrustPolicy !== 'per-version') {
    return null
  }

  const title = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalTitle',
    'orca.yaml scripts'
  )
  const description = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalDescription',
    'Approve shared repository scripts to run without prompting.'
  )
  const setupTrustPolicyTitle = t(
    'components.settings.RepositoryHooksSection.setupTrustPolicyTitle',
    'Ask again when orca.yaml setup changes'
  )
  const setupTrustPolicyDescription = t(
    'components.settings.RepositoryHooksSection.setupTrustPolicyDescription',
    'Trust only the exact setup script version you approved, and prompt again when a branch changes it.'
  )

  const needsArchive = hasSharedArchive && !repoWideApproved && isApproved
  const handleApprove = (): void => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void requestSettingsOrcaYamlApproval(
      repoId,
      hasSharedSetup && !needsArchive ? 'setup' : 'archive',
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

  const handleRevoke = (): void => {
    if (!isPairedHost) {
      clearOrcaHookTrustForRepo(repoId, hostId)
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setPending(true)
    void Promise.resolve(clearOrcaHookTrustForRepo(repoId, hostId))
      .catch(() => null)
      .finally(() => {
        refreshDesktopResidue()
        if (abortRef.current === controller) {
          abortRef.current = null
          setPending(false)
        }
      })
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      className="py-4"
      forceVisible={forceVisible}
      keywords={searchKeywords(
        [
          ['auto.components.settings.repository.search.603c68b68c', 'orca.yaml'],
          ['components.settings.RepositoryHooksSection.keywordApprove', 'approve'],
          ['components.settings.RepositoryHooksSection.keywordApproval', 'approval'],
          ['components.settings.RepositoryHooksSection.keywordTrust', 'trust'],
          ['components.settings.RepositoryHooksSection.keywordVersion', 'version'],
          ['components.settings.RepositoryHooksSection.keywordRevoke', 'revoke'],
          [
            'auto.components.settings.repository.search.8655e3387b',
            'hooks',
            { aliases: ['scripts'] }
          ]
        ],
        t
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-sm font-semibold">{title}</h5>
            <ApprovalBadge
              pairedTrustLoading={pairedTrustLoading}
              pairedTrustError={pairedTrustError}
              approvalKind={approvalKind}
              setupTrustPolicy={setupTrustPolicy}
            />
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex items-center gap-2">
          {(isApproved || hasPartialApproval) && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={pending || pairedTrustLoading}
              onClick={handleRevoke}
              aria-label={t(
                'components.settings.RepositoryHooksSection.revokeOrcaYamlApprovalAria',
                'Revoke approval of orca.yaml scripts'
              )}
            >
              {t('components.settings.RepositoryHooksSection.revokeOrcaYamlApproval', 'Revoke')}
            </Button>
          )}
          {pairedTrustError && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending}
              onClick={retryPairedTrust}
            >
              {t('common.retry', 'Retry')}
            </Button>
          )}
          {!pairedTrustError && (!isApproved || needsArchive) && hasSharedScript && (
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
      </div>
      {showSetupTrustPolicyToggle && onSetupTrustPolicyChange ? (
        <div className="mt-3 flex items-center justify-between gap-4 border-t border-border/50 pt-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-foreground">{setupTrustPolicyTitle}</p>
            <p className="text-xs text-muted-foreground">{setupTrustPolicyDescription}</p>
          </div>
          <Switch
            checked={setupTrustPolicy === 'per-version'}
            onCheckedChange={(checked) =>
              onSetupTrustPolicyChange(checked ? 'per-version' : 'always')
            }
            aria-label={setupTrustPolicyTitle}
          />
        </div>
      ) : null}
    </SearchableSetting>
  )
}

function ApprovalBadge({
  pairedTrustLoading,
  pairedTrustError,
  approvalKind,
  setupTrustPolicy
}: Pick<OrcaYamlApprovalState, 'pairedTrustLoading' | 'pairedTrustError' | 'approvalKind'> & {
  setupTrustPolicy: SetupTrustPolicy
}): React.JSX.Element {
  const t = useTranslate()
  return pairedTrustLoading ? (
    <Badge variant="outline">
      {t('auto.components.settings.RepositoryHooksSection.673a7fd10e', 'Checking...')}
    </Badge>
  ) : pairedTrustError ? (
    <Badge variant="warning">
      {t(
        'components.settings.RepositoryHooksSection.orcaYamlApprovalUnavailable',
        'Server approval unavailable'
      )}
    </Badge>
  ) : approvalKind === 'always' ? (
    <Badge variant="success">
      {t('components.settings.RepositoryHooksSection.orcaYamlAlwaysTrusted', 'Always trusted')}
    </Badge>
  ) : approvalKind === 'version' ? (
    <Badge variant={setupTrustPolicy === 'per-version' ? 'success' : 'outline'}>
      {t('components.settings.RepositoryHooksSection.orcaYamlTrustedVersion', 'Trusted version')}
    </Badge>
  ) : approvalKind === 'partial' ? (
    <Badge variant="warning">
      {t(
        'components.settings.RepositoryHooksSection.orcaYamlPartiallyApproved',
        'Partially approved'
      )}
    </Badge>
  ) : (
    <Badge variant="warning">
      {t('components.settings.RepositoryHooksSection.orcaYamlNeedsApproval', 'Needs approval')}
    </Badge>
  )
}
