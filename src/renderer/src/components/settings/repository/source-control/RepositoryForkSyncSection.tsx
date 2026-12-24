import { useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type {
  ForkSyncMode,
  GitForkSyncResult
} from '../../../../../../shared/git/remotes/git-fork-sync'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoMainWorktreeId } from '../../../../../../shared/worktree/id'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { syncRuntimeGitForkDefaultBranch } from '../../../../runtime/source-control/git/runtime-git-sync-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { UNRESOLVED_GIT_HOST_ERROR } from '@/store/slices/editor/git/git-operation-target'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

type RepositoryForkSyncSectionProps = {
  repo: Repo
  updateRepo: (repoId: string, updates: Pick<Repo, 'forkSyncMode'>) => void | Promise<boolean>
  forceVisible?: boolean
}

function formatForkSyncResult(result: GitForkSyncResult): { title: string; description?: string } {
  const branch =
    result.branchName ??
    translate('auto.components.settings.RepositoryForkSyncSection.defaultBranch', 'default branch')
  if (result.status === 'synced') {
    return {
      title: translate('auto.components.settings.RepositoryForkSyncSection.synced', 'Fork updated'),
      description:
        result.behind === 1
          ? translate(
              'auto.components.settings.RepositoryForkSyncSection.syncedDescriptionSingular',
              'Fast-forwarded {{branch}} by 1 commit.',
              { branch }
            )
          : translate(
              'auto.components.settings.RepositoryForkSyncSection.syncedDescriptionPlural',
              'Fast-forwarded {{branch}} by {{count}} commits.',
              { branch, count: result.behind }
            )
    }
  }
  if (result.status === 'up-to-date') {
    return {
      title: translate(
        'auto.components.settings.RepositoryForkSyncSection.upToDate',
        'Fork already up to date'
      ),
      description: translate(
        'auto.components.settings.RepositoryForkSyncSection.upToDateDescription',
        '{{branch}} already matches upstream.',
        { branch }
      )
    }
  }
  const reasonLabels: Record<NonNullable<GitForkSyncResult['reason']>, string> = {
    'missing-origin': translate(
      'auto.components.settings.RepositoryForkSyncSection.missingOrigin',
      'origin remote is missing.'
    ),
    'missing-upstream': translate(
      'auto.components.settings.RepositoryForkSyncSection.missingUpstream',
      'upstream remote is missing.'
    ),
    'upstream-mismatch': translate(
      'auto.components.settings.RepositoryForkSyncSection.upstreamMismatch',
      'upstream remote no longer matches this fork.'
    ),
    'missing-upstream-default-branch': translate(
      'auto.components.settings.RepositoryForkSyncSection.missingUpstreamBranch',
      'upstream default branch could not be resolved.'
    ),
    'missing-origin-branch': translate(
      'auto.components.settings.RepositoryForkSyncSection.missingOriginBranch',
      'origin does not have the upstream default branch.'
    ),
    diverged: translate(
      'auto.components.settings.RepositoryForkSyncSection.diverged',
      'origin has commits that are not in upstream.'
    )
  }
  const blockedDescription = result.reason ? reasonLabels[result.reason] : undefined
  return {
    title: translate(
      'auto.components.settings.RepositoryForkSyncSection.blocked',
      'Fork sync skipped'
    ),
    description:
      blockedDescription ??
      translate(
        'auto.components.settings.RepositoryForkSyncSection.blockedFallback',
        'Orca could not fast-forward this fork safely.'
      )
  }
}

export function RepositoryForkSyncSection({
  repo,
  updateRepo,
  forceVisible
}: RepositoryForkSyncSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const upstream = repo.upstream
  const [syncing, setSyncing] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const syncInFlightRef = useRef(false)
  if (!upstream) {
    return null
  }

  const mode = repo.forkSyncMode ?? 'ask'
  const updateMode = async (nextMode: ForkSyncMode): Promise<void> => {
    if (syncing || saving || nextMode === mode) {
      return
    }
    setSaveFailed(false)
    setSaving(true)
    const saved = await Promise.resolve(updateRepo(repo.id, { forkSyncMode: nextMode }))
      .catch(() => false)
      .finally(() => setSaving(false))
    setSaveFailed(saved === false)
    if (saved === false) {
      return
    }
    if (nextMode === 'safe-auto') {
      // Report safe-fast-forward eligibility immediately when automation enables rather than waiting for reload.
      void syncNow()
    }
  }
  const syncNow = async () => {
    if (syncInFlightRef.current) {
      return
    }
    syncInFlightRef.current = true
    setSyncing(true)
    try {
      const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
      if (!target) {
        throw new Error(UNRESOLVED_GIT_HOST_ERROR)
      }
      const result = await syncRuntimeGitForkDefaultBranch(
        {
          target,
          worktreeId: getRepoMainWorktreeId(repo),
          worktreePath: repo.path,
          connectionId: repo.connectionId ?? undefined
        },
        upstream
      )
      const message = formatForkSyncResult(result)
      if (result.status === 'blocked') {
        toast.message(message.title, { description: message.description })
      } else {
        toast.success(message.title, { description: message.description })
      }
    } catch (error) {
      const description =
        readIpcErrorDetail(error) ?? (error instanceof Error ? undefined : String(error))
      toast.error(
        t('auto.components.settings.RepositoryForkSyncSection.failed', 'Fork sync failed'),
        description ? { description } : undefined
      )
    } finally {
      syncInFlightRef.current = false
      setSyncing(false)
    }
  }

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.RepositoryForkSyncSection.1b00dcc746',
        'Keep fork up to date'
      )}
      description={t(
        'auto.components.settings.RepositoryForkSyncSection.description',
        'Safely fast-forward this fork from upstream.'
      )}
      keywords={searchKeywords(
        [
          repo.displayName,
          upstream.owner,
          upstream.repo,
          { key: 'auto.components.settings.repository.search.fork', fallback: 'fork' },
          { key: 'auto.components.settings.repository.search.upstream', fallback: 'upstream' },
          { key: 'auto.components.settings.repository.search.syncFork', fallback: 'sync fork' },
          {
            key: 'auto.components.settings.repository.search.keepForkUpToDate',
            fallback: 'Keep Fork Up to Date'
          },
          {
            key: 'auto.components.settings.repository.search.fastForward',
            fallback: 'fast-forward'
          },
          {
            key: 'auto.components.settings.repository.search.behindUpstream',
            fallback: 'behind upstream'
          },
          { key: 'auto.components.settings.repository.search.origin', fallback: 'origin' },
          {
            key: 'auto.components.settings.repository.search.defaultBranch',
            fallback: 'default branch'
          }
        ],
        t
      )}
      className="space-y-3 py-3"
      forceVisible={forceVisible}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-semibold">
            {t(
              'auto.components.settings.RepositoryForkSyncSection.1b00dcc746',
              'Keep fork up to date'
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RepositoryForkSyncSection.longDescription',
              'Fast-forward the fork’s default branch from upstream unless it has local-only commits or conflicts.'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RepositoryForkSyncSection.forkOf',
              'Fork of {{owner}}/{{repo}}',
              { owner: upstream.owner, repo: upstream.repo }
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void syncNow()}
          disabled={syncing}
          className="shrink-0"
        >
          <RefreshCw className={syncing ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {syncing
            ? t('auto.components.settings.RepositoryForkSyncSection.syncing', 'Syncing')
            : t('auto.components.settings.RepositoryForkSyncSection.c64463b5fc', 'Sync now')}
        </Button>
      </div>
      <SettingsSegmentedControl<ForkSyncMode>
        value={mode}
        onChange={updateMode}
        ariaLabel={t(
          'auto.components.settings.RepositoryForkSyncSection.modeLabel',
          'Fork sync mode'
        )}
        size="sm"
        options={[
          {
            value: 'ask',
            label: t('auto.components.settings.RepositoryForkSyncSection.ask', 'Ask'),
            disabled: syncing || saving
          },
          {
            value: 'safe-auto',
            label: t('auto.components.settings.RepositoryForkSyncSection.7a1ea2076d', 'Safe auto'),
            disabled: syncing || saving
          },
          {
            value: 'off',
            label: t('auto.components.settings.RepositoryForkSyncSection.off', 'Off'),
            disabled: syncing || saving
          }
        ]}
      />
      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
