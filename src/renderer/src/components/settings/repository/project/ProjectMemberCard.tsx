import { useRef, useState } from 'react'
import { ExternalLink, Folder, GitBranch, Globe, Trash2 } from 'lucide-react'
import type { GitRemoteIdentity } from '#shared/git/remotes/git-remote-identity'
import type { ProjectMember } from '#shared/project/project-types'
import { getProjectRemoteDisplay } from '@/components/repo/project-peek/project-remote-display'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'

type MemberDefaults = Pick<ProjectMember, 'defaultRemote' | 'defaultBaseBranch'>

type ProjectMemberCardProps = {
  member: ProjectMember
  displayPath?: string
  remoteIdentity?: GitRemoteIdentity
  isAnchor: boolean
  cannotRemove: boolean
  saving: boolean
  onRemove: () => void
  onUpdateDefaults?: (updates: MemberDefaults) => Promise<boolean>
  /** Extra control under the path, such as opening a Folder member as Git. */
  action?: React.ReactNode
}

type RecognizedRemote = {
  providerLabel: string
  repoSlug: string
  url: string | null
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

// A dotless host can be just an SSH alias. Use only a known web origin, even
// when the alias looks like a provider or the repository has no owner segment.
function explicitRemoteUrl(identity: GitRemoteIdentity, slug: string): string | null {
  const address = (identity.webOrigin ?? identity.remoteUrl).trim()
  const url = /^https?:\/\//i.test(address) ? URL.parse(address) : null
  if (!url) {
    return null
  }
  url.pathname = `/${slug}`
  return url.origin + url.pathname
}

function recognizeGitRemote(
  remoteIdentity: GitRemoteIdentity | undefined
): RecognizedRemote | null {
  const canonicalKey = remoteIdentity?.canonicalKey
  if (!canonicalKey) {
    return null
  }
  const trimmed = canonicalKey.trim().replace(/\/+$/, '')
  const slashIdx = trimmed.indexOf('/')
  if (slashIdx <= 0 || slashIdx === trimmed.length - 1) {
    return null
  }
  const host = trimmed.slice(0, slashIdx).toLowerCase()
  const slug = trimmed.slice(slashIdx + 1)
  const url = host.includes('.')
    ? (getProjectRemoteDisplay({ gitRemoteIdentity: remoteIdentity })?.webUrl ??
      `https://${trimmed}`)
    : explicitRemoteUrl(remoteIdentity, slug)

  if (host === 'github.com' || host.endsWith('.github.com')) {
    return { providerLabel: 'GitHub', repoSlug: slug, url }
  }
  if (host === 'gitlab.com' || host.includes('gitlab')) {
    return { providerLabel: 'GitLab', repoSlug: slug, url }
  }
  if (host === 'bitbucket.org' || host.includes('bitbucket')) {
    return { providerLabel: 'Bitbucket', repoSlug: slug, url }
  }
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) {
    return { providerLabel: 'Azure DevOps', repoSlug: slug, url }
  }
  if (host === 'codeberg.org') {
    return { providerLabel: 'Codeberg', repoSlug: slug, url }
  }
  if (host === 'git.sr.ht') {
    return { providerLabel: 'SourceHut', repoSlug: slug, url }
  }
  return { providerLabel: host, repoSlug: slug, url }
}

export function ProjectMemberCard({
  member,
  displayPath,
  remoteIdentity,
  isAnchor,
  cannotRemove,
  saving,
  onRemove,
  onUpdateDefaults,
  action
}: ProjectMemberCardProps): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<MemberDefaults>({})
  const stoppedDraft = useRef<MemberDefaults | null>(null)
  const edit = (change: MemberDefaults): void => setDraft((current) => ({ ...current, ...change }))
  const remoteText = draft.defaultRemote ?? member.defaultRemote ?? ''
  const baseBranchText = draft.defaultBaseBranch ?? member.defaultBaseBranch ?? ''
  const remote = recognizeGitRemote(remoteIdentity)
  const commitDefaults = async (
    automatic?: boolean,
    closeWaits?: () => boolean
  ): Promise<boolean> => {
    const { defaultRemote, defaultBaseBranch } = draft
    if (!onUpdateDefaults || (defaultRemote === undefined && defaultBaseBranch === undefined)) {
      return true
    }
    const saved = await onUpdateDefaults({
      defaultRemote: remoteText.trim() || undefined,
      defaultBaseBranch: baseBranchText.trim() || undefined
    })
    if (saved) {
      stoppedDraft.current = null
      // The fields stay usable meanwhile, so what was typed since is kept.
      setDraft((current) => {
        const next = {
          defaultRemote:
            current.defaultRemote === defaultRemote ? undefined : current.defaultRemote,
          defaultBaseBranch:
            current.defaultBaseBranch === defaultBaseBranch ? undefined : current.defaultBaseBranch
        }
        // The same object, or a window close already stopped for this draft stops again.
        return next.defaultRemote === current.defaultRemote &&
          next.defaultBaseBranch === current.defaultBaseBranch
          ? current
          : next
      })
    } else if (automatic === false && closeWaits?.() && stoppedDraft.current !== draft) {
      stoppedDraft.current = draft
      return false
    }
    return true
  }
  useSaveBeforeWindowClose(draft, commitDefaults)
  useSaveOnClose(() => void commitDefaults())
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
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card/60 px-4 py-3.5 transition-colors hover:border-border/80">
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
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">
              {member.displayName}
            </span>
            <SettingsBadge tone={member.kind === 'git' ? 'accent' : 'muted'}>
              {member.kind === 'folder'
                ? t('settings.project.members.badgeFolder', 'Folder')
                : t('settings.project.members.badgeGit', 'Git')}
            </SettingsBadge>
            {isAnchor ? (
              <SettingsBadge tone="muted">
                {t('settings.project.members.badgeInitial', 'Initial')}
              </SettingsBadge>
            ) : null}
          </div>

          {remote ? (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Globe className="size-3 shrink-0 opacity-70" />
              <span className="shrink-0 font-medium text-foreground/80">
                {remote.providerLabel}
              </span>
              <span className="opacity-50">·</span>
              {remote.url ? (
                <button
                  type="button"
                  onClick={() => {
                    if (remote.url) {
                      void openSystemHttpLink(remote.url)
                    }
                  }}
                  title={remote.url}
                  className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-foreground/85 transition-colors hover:text-primary hover:underline"
                >
                  <span className="truncate">{remote.repoSlug}</span>
                  <ExternalLink className="size-3 shrink-0 opacity-75" />
                </button>
              ) : (
                <span className="truncate font-mono">{remote.repoSlug}</span>
              )}
            </div>
          ) : member.kind === 'git' ? (
            <div className="text-2xs text-muted-foreground">
              {t('settings.project.members.localOnlyRemote', 'Local Git repository (no remote)')}
            </div>
          ) : null}

          {displayPath ? (
            <div title={displayPath} className="truncate font-mono text-2xs text-muted-foreground">
              {formatDisplayPath(displayPath)}
            </div>
          ) : null}

          {action}

          {member.kind === 'git' && onUpdateDefaults ? (
            <div className="flex flex-wrap items-center gap-2 pt-1.5">
              <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span>{t('settings.project.members.defaultRemoteLabel', 'Remote')}</span>
                <input
                  type="text"
                  value={remoteText}
                  onChange={(event) => edit({ defaultRemote: event.target.value })}
                  onBlur={() => void commitDefaults()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
                      event.currentTarget.blur()
                    }
                  }}
                  placeholder={t('settings.project.members.defaultRemotePlaceholder', 'origin')}
                  className="h-6 w-24 rounded-md border border-input bg-transparent px-2 font-mono text-2xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                  aria-label={t('settings.project.members.defaultRemoteAria', 'Default git remote')}
                />
              </label>
              <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span>{t('settings.project.members.defaultBaseBranchLabel', 'Base branch')}</span>
                <input
                  type="text"
                  value={baseBranchText}
                  onChange={(event) => edit({ defaultBaseBranch: event.target.value })}
                  onBlur={() => void commitDefaults()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
                      event.currentTarget.blur()
                    }
                  }}
                  placeholder={t('settings.project.members.defaultBasePlaceholder', 'Default')}
                  className="h-6 w-32 rounded-md border border-input bg-transparent px-2 font-mono text-2xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                  aria-label={t(
                    'settings.project.members.defaultBaseBranchAria',
                    'Default base branch'
                  )}
                />
              </label>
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
