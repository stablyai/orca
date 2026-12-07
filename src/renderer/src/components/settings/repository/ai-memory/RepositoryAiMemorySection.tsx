import { useCallback, useEffect, useMemo, useState } from 'react'
import { Brain, Link2, Loader2, RefreshCw, Unlink } from 'lucide-react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AiMemoryBootstrapSnapshot } from '../../../../../../shared/ai-memory/ai-memory-types'
import {
  getAiMemoryBootstrapSnapshot,
  setPendingAiMemoryHostTarget,
  unlinkAiMemoryRepo
} from '@/runtime/ai-memory/ai-memory-client'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AiMemoryLinkProjectDialog } from '@/components/ai-memory/AiMemoryLinkProjectDialog'

type RepositoryAiMemorySectionProps = {
  repo: Repo
  forceVisible?: boolean
}

export function RepositoryAiMemorySection({
  repo,
  forceVisible = false
}: RepositoryAiMemorySectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStore((state) => state.settingsSearchQuery)
  const openAiMemoryPage = useAppStore((state) => state.openAiMemoryPage)
  const owner = getRepoExecutionHostId(repo)
  const target = useMemo(
    () =>
      repo.connectionId || parseExecutionHostId(owner)?.kind === 'ssh'
        ? null
        : ipcOrRuntimeTargetForHostId(owner),
    [owner, repo.connectionId]
  )

  const [snapshot, setSnapshot] = useState<AiMemoryBootstrapSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)

  const load = useCallback(async () => {
    if (!target) {
      setSnapshot(null)
      setLoadError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      const next = await getAiMemoryBootstrapSnapshot(target)
      setSnapshot(next)
    } catch (error) {
      setSnapshot(null)
      setLoadError(error instanceof Error ? error.message : String(error))
    }
    setLoading(false)
  }, [target])

  useEffect(() => {
    void load()
  }, [load, repo.id])

  if (!target || (!forceVisible && searchQuery.trim())) {
    return null
  }

  const repoView = snapshot?.linkedRepos.find((item) => item.repoId === repo.id) ?? null
  const link = repoView?.link ?? null

  const handleUnlink = async (): Promise<void> => {
    try {
      const next = await unlinkAiMemoryRepo(target, {
        repoId: repo.id,
        repoPath: repo.path,
        removeMarkerFile: false
      })
      setSnapshot(next)
      toast.success(t('settings.aiMemory.unlinked', 'Project unlinked from Orca.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <>
      <SettingsGroup
        title={t('settings.repoAiMemory.title', 'AI Memory')}
        description={t(
          'settings.repoAiMemory.description',
          'Link this repository to an AI Memory project so agents share persistent knowledge across sessions.'
        )}
      >
        <div className="flex items-center justify-between gap-4 py-3.5">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t('settings.aiMemory.loading', 'Loading AI Memory configuration...')}
            </div>
          ) : loadError ? (
            <>
              <div className="min-w-0 space-y-1">
                <span className="text-sm font-medium text-foreground">
                  {t('settings.repoAiMemory.loadFailed', 'Could not load AI Memory status')}
                </span>
                <p className="text-2xs break-words text-muted-foreground">{loadError}</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
                <RefreshCw className="mr-1.5 size-3.5" />
                {t('common.retry', 'Retry')}
              </Button>
            </>
          ) : (
            <>
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">
                    {link
                      ? t('settings.repoAiMemory.linked', 'Linked project')
                      : t('settings.repoAiMemory.unlinked', 'No memory project linked')}
                  </span>
                  {link ? (
                    <>
                      <Badge variant="secondary">
                        <span className="font-mono">
                          {link.workspace}/{link.project}
                        </span>
                      </Badge>
                      {link.source === 'auto' ? (
                        <Badge variant="outline">
                          {t('settings.aiMemory.autoMatched', 'Auto')}
                        </Badge>
                      ) : null}
                    </>
                  ) : null}
                </div>
                <p className="text-2xs text-muted-foreground">
                  {link?.markerPath
                    ? t('settings.repoAiMemory.markerPath', 'Marker file: {{path}}', {
                        path: link.markerPath
                      })
                    : t(
                        'settings.repoAiMemory.hint',
                        'Link an existing project or create a new one with .ai-memory.toml.'
                      )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {link ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPendingAiMemoryHostTarget(target)
                      openAiMemoryPage()
                    }}
                  >
                    <Brain className="mr-1.5 size-3.5" />
                    {t('settings.repoAiMemory.view', 'View')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setDialogOpen(true)}
                  disabled={!snapshot}
                >
                  <Link2 className="mr-1.5 size-3.5" />
                  {link
                    ? t('settings.aiMemory.changeLink', 'Change')
                    : t('settings.aiMemory.link', 'Link')}
                </Button>
                {link && link.source !== 'auto' ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    title={t('settings.aiMemory.unlink', 'Unlink')}
                    onClick={() => void handleUnlink()}
                  >
                    <Unlink className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </SettingsGroup>

      {snapshot ? (
        <AiMemoryLinkProjectDialog
          target={target}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          repos={snapshot.linkedRepos}
          projects={snapshot.projects}
          defaultWorkspace={
            snapshot.config.providers[snapshot.config.activeProviderId]?.defaultWorkspace ??
            'default'
          }
          initialRepoId={repo.id}
          onLinked={load}
        />
      ) : null}
    </>
  )
}
