import { useEffect } from 'react'
import { Check, LoaderCircle, RotateCcw, Sparkles, X } from 'lucide-react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { selectSavedWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeCardsIntroChoice } from '@/store/slices/ui/ui-slice-contract-contextual'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { trackWorktreeCardsIntroAction } from './worktree-card-style-telemetry'
import { keepNewWorktreeCards, useWorktreeCardsKeepPending } from './worktree-cards-intro-keep'
import { WorktreeCardStyleTiles, type WorktreeCardStyleTilesMode } from './WorktreeCardStyleTiles'
import { WorktreeCardsIntroPanel } from './WorktreeCardsIntroPanel'

const KEPT_HINT_MS = 8000

type IntroNoticeState = {
  mode: WorktreeCardStyleTilesMode
  choice: WorktreeCardsIntroChoice
}

/**
 * Opens once for Classic users (Classic vs New) or Experimental v1 users (Experimental v1 vs v2).
 * The open note's switch lives in the store so it survives remounts and previews live on the sidebar.
 */
function useWorktreeCardsIntroNotice(): IntroNoticeState | null {
  // Why no hydration check: the flags default to true until persisted values arrive.
  const classicSeen = useAppStore((s) => s.worktreeCardsIntroNoticeSeen)
  const v2Seen = useAppStore((s) => s.worktreeCardsV2IntroNoticeSeen)
  const savedStyle = useAppStore((s) =>
    s.settings ? selectSavedWorktreeCardStyle(s.settings) : null
  )
  const hasProjects = useAppStore((s) => s.repos.length > 0 || selectFolderWorkspaces(s).length > 0)
  const choice = useAppStore((s) => s.worktreeCardsIntroChoice)

  useEffect(() => {
    // Why skip paired web clients: local defaults can land before the host's setting; the desktop window decides.
    if (savedStyle === null || isPairedWebClientWindow()) {
      return
    }
    const store = useAppStore.getState()
    if (savedStyle === 'v2') {
      // Already on Experimental v2: nothing to try, even if they switch back later.
      if (!store.worktreeCardsIntroNoticeSeen) {
        store.markWorktreeCardsIntroNoticeSeen()
      }
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      return
    }
    if (savedStyle === 'classic') {
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      if (store.worktreeCardsIntroNoticeSeen || !hasProjects) {
        return
      }
      store.markWorktreeCardsIntroNoticeSeen()
      store.setWorktreeCardsIntroChoice('v2')
      trackWorktreeCardsIntroAction('shown', 'v2')
      return
    }
    // savedStyle === 'v1'
    if (!store.worktreeCardsIntroNoticeSeen) {
      store.markWorktreeCardsIntroNoticeSeen()
    }
    if (store.worktreeCardsV2IntroNoticeSeen || !hasProjects) {
      return
    }
    store.markWorktreeCardsV2IntroNoticeSeen()
    store.markWorktreeCardsUpdateNoticeSeen()
    store.setWorktreeCardsIntroChoice('v2')
    trackWorktreeCardsIntroAction('shown', 'v2')
  }, [classicSeen, v2Seen, savedStyle, hasProjects])

  useEffect(() => {
    // Why: switching to v2 (or another style) in the options menu or Settings while open answers it.
    if (
      choice !== null &&
      (savedStyle === 'v2' ||
        (savedStyle === 'classic' && choice === 'v1') ||
        (savedStyle === 'v1' && choice === 'classic'))
    ) {
      useAppStore.getState().setWorktreeCardsIntroChoice(null)
    }
  }, [savedStyle, choice])

  if (choice === null || savedStyle === null || savedStyle === 'v2') {
    return null
  }
  return {
    mode: savedStyle === 'v1' ? 'v1-to-v2' : 'classic-to-v2',
    choice
  }
}

const HEADING_ID = 'worktree-cards-intro-notice-heading'

export function WorktreeCardsIntroNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const notice = useWorktreeCardsIntroNotice()
  const saving = useWorktreeCardsKeepPending()
  if (notice === null) {
    return null
  }
  const { mode, choice } = notice
  const isV1Upgrade = mode === 'v1-to-v2'
  const store = useAppStore.getState
  const dismiss = (withToast: boolean): void => {
    // Why: Keep is the commitment point; nothing may answer Classic/v1 while its write is in flight.
    if (saving) {
      return
    }
    trackWorktreeCardsIntroAction('dismissed', choice)
    store().setWorktreeCardsIntroChoice(null)
    if (withToast) {
      toast(
        isV1Upgrade
          ? t(
              'sidebar.worktreeCardsV2IntroNotice.laterToast',
              'Try Experimental v2 any time from Workspace options › Card style'
            )
          : t(
              'sidebar.worktreeCardsIntroNotice.laterToast',
              'Try the new cards any time from Workspace options › Card style'
            )
      )
    }
  }
  // Why no local close: the saved setting closes the note, so a failed save leaves it open to retry.
  const keep = (): void => void keepNewWorktreeCards()
  return (
    <WorktreeCardsIntroPanel labelledBy={HEADING_ID} onEscape={() => dismiss(true)}>
      <div className="flex items-center gap-2">
        <Sparkles aria-hidden="true" className="size-3.5 shrink-0 text-unread" />
        <p id={HEADING_ID} className="min-w-0 flex-1 text-sm font-semibold leading-snug">
          {isV1Upgrade
            ? t('sidebar.worktreeCardsV2IntroNotice.title', 'Try Experimental v2')
            : t('sidebar.worktreeCardsIntroNotice.title', 'Try the new cards')}
        </p>
        <Button
          variant="muted-field-icon"
          size="icon-xs"
          className="-my-1 -mr-1"
          onClick={() => dismiss(true)}
          aria-disabled={saving || undefined}
          aria-label={t('sidebar.worktreeCardsIntroNotice.dismiss', 'Not now')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <p className="mt-1 mb-3 leading-snug text-muted-foreground">
        {isV1Upgrade
          ? t(
              'sidebar.worktreeCardsV2IntroNotice.body',
              'Folded agent marks, inline child chips, and bold unread titles on a cleaner card.'
            )
          : t(
              'sidebar.worktreeCardsIntroNotice.body',
              'Agent status, bold unread titles and child summaries on every card.'
            )}
      </p>
      <WorktreeCardStyleTiles
        mode={mode}
        value={choice}
        disabled={saving}
        onChange={(next) => {
          if (next === choice || saving) {
            return
          }
          trackWorktreeCardsIntroAction('flipped', next)
          store().setWorktreeCardsIntroChoice(next)
        }}
      />
      <p className="mt-3 flex items-start gap-1.5 text-xs leading-snug text-muted-foreground">
        <RotateCcw aria-hidden="true" className="mt-px size-3 shrink-0" />
        <span>
          <Trans
            i18n={i18n}
            defaults={t(
              'sidebar.worktreeCardsIntroNotice.switchBack',
              'Switch back anytime in <path>Workspace options › Card style</path>'
            )}
            components={{
              path: <span className="font-semibold whitespace-nowrap text-foreground" />
            }}
          />
        </span>
      </p>
      <div className="mt-3.5 flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-7"
          onClick={() => dismiss(true)}
          aria-disabled={saving || undefined}
        >
          {t('sidebar.worktreeCardsIntroNotice.dismiss', 'Not now')}
        </Button>
        {choice === 'v2' ? (
          // Why aria-disabled, not disabled: the pressed button keeps focus while the save runs.
          <Button
            size="sm"
            className="h-7"
            onClick={keep}
            aria-disabled={saving || undefined}
            aria-busy={saving || undefined}
          >
            {/* Why equal side slots: the spinner appears without changing the button's width. */}
            <span className="grid grid-cols-[12px_auto_12px] items-center gap-1">
              <span aria-hidden="true" className="flex">
                {saving ? (
                  <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                ) : null}
              </span>
              {isV1Upgrade
                ? t('sidebar.worktreeCardsV2IntroNotice.keep', 'Keep v2')
                : t('sidebar.worktreeCardsIntroNotice.keep', 'Keep new')}
            </span>
          </Button>
        ) : (
          <Button size="sm" className="h-7" onClick={() => dismiss(false)}>
            {isV1Upgrade
              ? t('sidebar.worktreeCardsV2IntroNotice.useV1', 'Keep v1')
              : t('sidebar.worktreeCardsIntroNotice.useClassic', 'Use classic')}
          </Button>
        )}
      </div>
    </WorktreeCardsIntroPanel>
  )
}

/** Shown under Workspace options once someone keeps the new cards, so they know where to switch back. */
export function WorktreeCardsKeptHintContent(): React.JSX.Element {
  const t = useTranslate()
  const close = (): void => useAppStore.getState().setWorktreeCardsIntroKeptHintOpen(false)
  useEffect(() => {
    const timer = window.setTimeout(close, KEPT_HINT_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <PopoverContent
      side="bottom"
      align="end"
      alignOffset={-6}
      sideOffset={8}
      tone="inverted"
      className="w-56 cursor-default"
      onOpenAutoFocus={(event) => event.preventDefault()}
      onClick={close}
    >
      <PopoverArrow tone="inverted" />
      <div className="flex items-center gap-1.5 font-semibold">
        <Check aria-hidden="true" className="size-3.5 shrink-0" />
        {t('sidebar.worktreeCardsIntroNotice.keptTitle', 'New cards are on')}
      </div>
      <p className="mt-0.5 pl-5 leading-snug opacity-70">
        {t('sidebar.worktreeCardsIntroNotice.keptBody', 'Change it here, under Card style.')}
      </p>
    </PopoverContent>
  )
}
