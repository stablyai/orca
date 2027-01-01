import { useCallback, useRef, useState } from 'react'
import { ChevronRight, Link2Off, Loader2, MoreHorizontal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'
import type { SkillCloudOwnedShare } from '#shared/skills/sharing/skill-cloud-contract'
import { skillCountLabel } from '../presentation/skill-display-labels'
import { isSkillBundleVersion } from './skill-share-version-summary'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const CREATED_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric'
}

function createdLabel(createdAt: string, t: Translate = translate, intlLocale?: string): string {
  const parsed = new Date(createdAt)
  return Number.isNaN(parsed.getTime())
    ? t('auto.components.skills.SkillRow.updatedUnknown', 'No date')
    : uiDateTimeFormat(CREATED_OPTIONS, intlLocale).format(parsed)
}

/** Fetch package membership only on expansion because the shares endpoint omits it; avoid one request per collapsed link. */
function useShareContents(share: SkillCloudOwnedShare): {
  names: string[] | null
  failed: boolean
  load: (force?: boolean) => void
} {
  const [names, setNames] = useState<string[] | null>(null)
  const [failed, setFailed] = useState(false)
  const loadingRef = useRef(false)

  const load = (force = false): void => {
    if (loadingRef.current || (!force && (names || failed))) {
      return
    }
    loadingRef.current = true
    setFailed(false)
    void (async () => {
      try {
        const operation = await window.api.skills.getPackage(share.packageId)
        if (operation.status !== 'ok') {
          setFailed(true)
          loadingRef.current = false
          return
        }
        const version = operation.value.versions.at(0)
        setNames(
          version && isSkillBundleVersion(version)
            ? version.manifest.skills.map((entry) => entry.name)
            : [share.name]
        )
        loadingRef.current = false
      } catch {
        setFailed(true)
        loadingRef.current = false
      }
    })()
  }

  return { names, failed, load }
}

export function SkillSharedLinkRow({
  share,
  busy,
  onRevoke,
  onDeleted
}: {
  share: SkillCloudOwnedShare
  busy: boolean
  onRevoke: () => void
  onDeleted: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const confirm = useConfirmationDialog()
  const [deleting, setDeleting] = useState(false)
  const { names, failed, load } = useShareContents(share)
  // One open question or action per row; losing the row or its package drops the question.
  const asking = useRef<AbortController | null>(null)
  const abortOnRemoval = useCallback(() => () => asking.current?.abort(), [])

  const deletePackage = async (): Promise<void> => {
    setDeleting(true)
    try {
      // Offline and server errors reject; report them like any other failed delete.
      const operation = await (async () =>
        window.api.skills.deletePackage(share.packageId))().catch(() => null)
      if (operation?.status !== 'ok') {
        toast.error(
          t(
            'auto.components.skills.SkillSharedLinkRow.deleteFailed',
            'Orca could not delete this from the Cloud.'
          )
        )
        return
      }
      toast.success(
        t('auto.components.skills.SkillSharedLinkRow.deleted', 'Deleted from the Cloud')
      )
      onDeleted()
    } finally {
      setDeleting(false)
    }
  }

  const ask = async (action: 'revoke' | 'delete'): Promise<void> => {
    if (busy || asking.current) {
      return
    }
    const question = new AbortController()
    asking.current = question
    const revoking = action === 'revoke'
    await confirm({
      title: revoking
        ? t('auto.components.settings.shareSkills.unshare', 'Unshare')
        : t('auto.components.skills.SkillSharedLinkRow.deletePackage', 'Delete from the Cloud'),
      description: `${share.name}\n${share.url}`,
      descriptionClassName: 'break-words',
      confirmLabel: revoking
        ? t('auto.components.settings.shareSkills.confirmUnshare', 'Confirm unshare')
        : t('auto.components.skills.SkillSharedLinkRow.deleteWithLinks', 'Delete with all links'),
      confirmVariant: 'destructive',
      ignoresOpeningGesture: true,
      signal: question.signal
    })
      .then((confirmed) => {
        if (confirmed && !question.signal.aborted) {
          return revoking ? onRevoke() : deletePackage()
        }
      })
      .finally(() => {
        asking.current = null
      })
  }

  return (
    <li key={share.packageId} ref={abortOnRemoval}>
      <Collapsible className="group/link" onOpenChange={(open) => open && load()}>
        <div className="flex items-center gap-3 px-3 py-2">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{share.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {share.url}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {createdLabel(share.createdAt, t, intlLocale)}
            </span>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/link:rotate-90" />
          </CollapsibleTrigger>
          <CopyTextButton
            size="icon-sm"
            text={share.url}
            writeText={copyLinkText}
            label={t('auto.components.settings.shareSkills.copyLink', 'Copy link')}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="shrink-0 text-muted-foreground hover:text-destructive"
                aria-disabled={busy || deleting}
                onClick={() => void ask('revoke')}
                aria-label={t('auto.components.settings.shareSkills.unshare', 'Unshare')}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Link2Off />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('auto.components.settings.shareSkills.unshare', 'Unshare')}
            </TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="shrink-0"
                aria-label={t(
                  'auto.components.skills.SkillSharedLinkRow.moreActions',
                  'More actions for {{name}}',
                  { name: share.name }
                )}
              >
                {deleting ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {/* Deleting the published package is more destructive than unsharing, so keep it in the nested menu. */}
              <DropdownMenuItem
                variant="destructive"
                disabled={busy || deleting}
                onSelect={() => void ask('delete')}
              >
                <Trash2 />
                {t(
                  'auto.components.skills.SkillSharedLinkRow.deletePackage',
                  'Delete from the Cloud'
                )}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CollapsibleContent className="collapsible-height-content px-3 pb-3">
          {failed ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.skills.SkillSharedLinkRow.contentsUnavailable',
                  'Could not load what this link contains.'
                )}
              </p>
              <Button type="button" variant="ghost" size="xs" onClick={() => load(true)}>
                {t('auto.components.skills.SkillsPage.retry', 'Retry')}
              </Button>
            </div>
          ) : names ? (
            <div className="rounded-md border border-border p-2">
              <p className="pb-1 text-[11px] text-muted-foreground">
                {skillCountLabel(names.length, t)}
              </p>
              <ul className="scrollbar-sleek max-h-48 space-y-0.5 overflow-y-auto">
                {names.map((name) => (
                  <li key={name} className="truncate text-xs">
                    {name}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              {t('auto.components.skills.SkillSharedLinkRow.loading', 'Loading contents…')}
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}
