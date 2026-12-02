import { ExternalLink, Folder, GitBranch, Trash2 } from 'lucide-react'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'

type ProjectMemberCardProps = {
  member: ProjectMember
  displayPath?: string
  remoteCanonicalKey?: string
  isAnchor: boolean
  cannotRemove: boolean
  saving: boolean
  onRemove: () => void
}

function formatDisplayPath(fullPath: string): string {
  const macHome = /^\/Users\/[^/]+(\/.*)?$/.exec(fullPath)
  if (macHome) {
    return `~${macHome[1] ?? ''}`
  }
  const linuxHome = /^\/home\/[^/]+(\/.*)?$/.exec(fullPath)
  if (linuxHome) {
    return `~${linuxHome[1] ?? ''}`
  }
  return fullPath
}

function formatRemoteDisplay(
  canonicalKey: string | undefined
): { label: string; url: string | null } | null {
  if (!canonicalKey) {
    return null
  }
  const trimmed = canonicalKey.trim().replace(/\/+$/, '')
  const slashIdx = trimmed.indexOf('/')
  if (slashIdx <= 0 || slashIdx === trimmed.length - 1) {
    return null
  }
  const host = trimmed.slice(0, slashIdx)
  const tail = trimmed.slice(slashIdx + 1)
  return {
    label: host === 'github.com' ? tail : trimmed,
    url: host.includes('.') ? `https://${trimmed}` : null
  }
}

export function ProjectMemberCard({
  member,
  displayPath,
  remoteCanonicalKey,
  isAnchor,
  cannotRemove,
  saving,
  onRemove
}: ProjectMemberCardProps): React.JSX.Element {
  const t = useTranslate()
  const remoteInfo = formatRemoteDisplay(remoteCanonicalKey)
  const removeDisabledReason = isAnchor
    ? t(
        'settings.project.members.anchorRemoveDisabled',
        'The initial repository anchors this project and cannot be removed.'
      )
    : t(
        'settings.project.members.lastMemberRemoveDisabled',
        'A project must include at least one repository or folder.'
      )

  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3.5 transition-colors hover:border-border/80">
      <div className="flex min-w-0 items-center gap-3.5">
        <span
          className={
            member.kind === 'git'
              ? 'flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary'
              : 'flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-muted-foreground'
          }
        >
          {member.kind === 'folder' ? (
            <Folder className="size-4" />
          ) : (
            <GitBranch className="size-4" />
          )}
        </span>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              {member.displayName}
            </span>
            <Badge variant="secondary">
              {member.kind === 'folder'
                ? t('settings.project.members.badgeFolder', 'Folder')
                : t('settings.project.members.badgeGit', 'Git')}
            </Badge>
            {isAnchor ? (
              <Badge variant="outline">
                {t('settings.project.members.badgeInitial', 'Initial')}
              </Badge>
            ) : null}
          </div>
          {remoteInfo ? (
            <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              {remoteInfo.url ? (
                <button
                  type="button"
                  onClick={() => {
                    if (remoteInfo.url) {
                      void openSystemHttpLink(remoteInfo.url)
                    }
                  }}
                  className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-foreground/80 transition-colors hover:text-primary hover:underline"
                >
                  <span className="truncate">{remoteInfo.label}</span>
                  <ExternalLink className="size-3 shrink-0 opacity-75" />
                </button>
              ) : (
                <span className="truncate font-mono">{remoteInfo.label}</span>
              )}
            </div>
          ) : null}
          {displayPath ? (
            <div title={displayPath} className="truncate font-mono text-2xs text-muted-foreground">
              {formatDisplayPath(displayPath)}
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center">
        {cannotRemove ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="inline-flex">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost-muted-destructive"
                  disabled
                  aria-label={removeDisabledReason}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={6}>
              {removeDisabledReason}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted-destructive"
            disabled={saving}
            onClick={onRemove}
            aria-label={t('settings.project.members.remove', 'Remove member')}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  )
}
