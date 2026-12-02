import { useEffect } from 'react'
import { Check, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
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
      trackWorktreeCardsIntroAction('shown', 'v2', 'classic')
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
    trackWorktreeCardsIntroAction('shown', 'v2', 'v1')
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
  const fromStyle = isV1Upgrade ? 'v1' : 'classic'
  const store = useAppStore.getState
  const dismiss = (): void => {
    // Why: Keep is the commitment point; nothing may answer Classic/v1 while its write is in flight.
    if (saving) {
      return
    }
    trackWorktreeCardsIntroAction('dismissed', choice, fromStyle)
    store().setWorktreeCardsIntroChoice(null)
    toast(
      t(
        'sidebar.worktreeCardsIntroNotice.laterToast',
        'Try the new cards any time from Workspace options › Card style'
      )
    )
  }
  const keepCurrent = (): void => {
    if (saving) {
      return
    }
    trackWorktreeCardsIntroAction('kept', choice, fromStyle)
    store().setWorktreeCardsIntroChoice(null)
  }
  // Why no local close: the saved setting closes the note, so a failed save leaves it open to retry.
  const keep = (): void => void keepNewWorktreeCards(fromStyle)
  return (
    <WorktreeCardsIntroPanel labelledBy={HEADING_ID} onEscape={dismiss}>
      <div className="flex items-start justify-between gap-2">
        <p id={HEADING_ID} className="min-w-0 flex-1 text-[13px] font-semibold leading-snug">
          {t('sidebar.worktreeCardsIntroNotice.title', 'A newer experimental card is available')}
        </p>
        <Button
          variant="muted-field-icon"
          size="icon-xs"
          className="-mt-0.5 -mr-1 shrink-0"
          onClick={dismiss}
          aria-disabled={saving || undefined}
          aria-label={t('sidebar.worktreeCardsIntroNotice.dismiss', 'Not now')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
        {t('sidebar.worktreeCardsIntroNotice.body', 'Previewing live in your sidebar.')}
      </p>
      <div className="mt-3 flex items-center justify-between gap-2.5">
        <WorktreeCardStyleTiles
          mode={mode}
          value={choice}
          disabled={saving}
          onChange={(next) => {
            if (next === choice || saving) {
              return
            }
            trackWorktreeCardsIntroAction('flipped', next, fromStyle)
            store().setWorktreeCardsIntroChoice(next)
          }}
        />
        {choice === 'v2' ? (
          // Why aria-disabled, not disabled: the pressed button keeps focus while the save runs.
          <Button
            size="xs"
            className="shrink-0"
            onClick={keep}
            aria-disabled={saving || undefined}
            aria-busy={saving || undefined}
          >
            {/* Why equal side slots: the spinner appears without changing the button's width. */}
            <span className="grid grid-cols-[10px_auto_10px] items-center gap-1">
              <span aria-hidden="true" className="flex">
                {saving ? (
                  <LoaderCircle className="size-2.5 animate-spin motion-reduce:animate-none" />
                ) : null}
              </span>
              {t('sidebar.worktreeCardsIntroNotice.keep', 'Keep new')}
            </span>
          </Button>
        ) : (
          <Button size="xs" className="shrink-0" onClick={keepCurrent}>
            {isV1Upgrade
              ? t('sidebar.worktreeCardsIntroNotice.keepCurrent', 'Keep current')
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
