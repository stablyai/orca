import { Link2, Unlink } from 'lucide-react'
import type { AiMemoryLinkedRepoView } from '../../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type AiMemoryProjectLinksCardProps = {
  linkedRepos: AiMemoryLinkedRepoView[]
  onOpenLink: (repoId: string) => void
  onUnlink: (repoId: string, repoPath: string) => void
}

export function AiMemoryProjectLinksCard({
  linkedRepos,
  onOpenLink,
  onUnlink
}: AiMemoryProjectLinksCardProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup
      id="ai-memory-project-links"
      title={t('settings.aiMemory.projectLinksTitle', 'Linked projects')}
      description={t(
        'settings.aiMemory.projectLinksDesc',
        'Map each Orca repository or folder workspace to its AI Memory project.'
      )}
    >
      {linkedRepos.length === 0 ? (
        <div className="py-5 text-xs text-muted-foreground">
          {t(
            'settings.aiMemory.noRepos',
            'No repositories or folder workspaces added in Orca yet.'
          )}
        </div>
      ) : (
        <div className="divide-y divide-border">
          {linkedRepos.map((repo) => (
            <div
              key={repo.repoId}
              data-settings-row=""
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {repo.projectGroupName
                      ? `${repo.projectGroupName} / ${repo.repoName}`
                      : repo.repoName}
                  </span>
                  {repo.link ? (
                    <>
                      <Badge variant="secondary">
                        <span className="font-mono">
                          {repo.link.workspace}/{repo.link.project}
                        </span>
                      </Badge>
                      {repo.link.source === 'auto' ? (
                        <Badge variant="outline">
                          {t('settings.aiMemory.autoMatched', 'Auto')}
                        </Badge>
                      ) : null}
                    </>
                  ) : (
                    <Badge variant="outline">
                      {t('settings.aiMemory.notLinked', 'Not linked')}
                    </Badge>
                  )}
                </div>
                <div className="truncate font-mono text-2xs text-muted-foreground">
                  {repo.repoPath}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenLink(repo.repoId)}
                >
                  <Link2 className="mr-1.5 size-3.5" />
                  {repo.link
                    ? t('settings.aiMemory.changeLink', 'Change')
                    : t('settings.aiMemory.link', 'Link')}
                </Button>
                {repo.link && repo.link.source !== 'auto' ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    title={t('settings.aiMemory.unlink', 'Unlink')}
                    onClick={() => onUnlink(repo.repoId, repo.repoPath)}
                  >
                    <Unlink className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </SettingsGroup>
  )
}
