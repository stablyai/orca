import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { reviewOrcaYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { isDesktopHookRepoTrusted } from '@/runtime/repo-hooks/hook-script-confirmation'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

type OrcaYamlApprovalRowProps = {
  repoId: string
  hostId: ExecutionHostId
  hasSharedSetup: boolean
  forceVisible?: boolean
}

async function requestSettingsOrcaYamlApproval(
  repoId: string,
  scriptKind: 'setup' | 'archive',
  hostId: ExecutionHostId,
  setPending: (pending: boolean) => void
): Promise<void> {
  setPending(true)
  try {
    await reviewOrcaYamlApproval(useAppStore.getState, repoId, scriptKind, hostId, 'settings')
  } catch (error) {
    console.error('Failed to review orca.yaml approval:', error)
  } finally {
    setPending(false)
  }
}

export function OrcaYamlApprovalRow({
  repoId,
  hostId,
  hasSharedSetup,
  forceVisible = false
}: OrcaYamlApprovalRowProps): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const repos = useAppStore((state) => state.repos)
  const projectGroups = useAppStore((state) => state.projectGroups)
  const repoTrust = useAppStore((state) => state.trustedOrcaHooks[repoId])
  // Why 'archive': folders require repo-wide trust for archive scripts, matching delete checks.
  const isApproved = useMemo(
    () =>
      isDesktopHookRepoTrusted(
        { repos, projectGroups, trustedOrcaHooks: repoTrust ? { [repoId]: repoTrust } : {} },
        repoId,
        'workspace',
        'archive',
        hostId
      ),
    [repos, projectGroups, repoTrust, repoId, hostId]
  )
  const clearOrcaHookTrustForRepo = useAppStore((state) => state.clearOrcaHookTrustForRepo)

  const title = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalTitle',
    'orca.yaml scripts'
  )
  const description = t(
    'components.settings.RepositoryHooksSection.orcaYamlApprovalDescription',
    'Approve shared repository scripts to run without prompting.'
  )

  const handleApprove = (): void => {
    void requestSettingsOrcaYamlApproval(
      repoId,
      hasSharedSetup ? 'setup' : 'archive',
      hostId,
      setPending
    )
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      className="py-4"
      forceVisible={forceVisible}
      keywords={['orca.yaml', 'approve', 'approval', 'trust', 'revoke', 'scripts', 'hooks']}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-sm font-semibold">{title}</h5>
            {isApproved ? (
              <Badge variant="success">
                {t('components.settings.RepositoryHooksSection.orcaYamlApproved', 'Approved')}
              </Badge>
            ) : (
              <Badge variant="warning">
                {t(
                  'components.settings.RepositoryHooksSection.orcaYamlNeedsApproval',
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
            onClick={() => clearOrcaHookTrustForRepo(repoId)}
            aria-label={t(
              'components.settings.RepositoryHooksSection.revokeOrcaYamlApprovalAria',
              'Revoke approval of orca.yaml scripts'
            )}
          >
            {t('components.settings.RepositoryHooksSection.revokeOrcaYamlApproval', 'Revoke')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending}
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
