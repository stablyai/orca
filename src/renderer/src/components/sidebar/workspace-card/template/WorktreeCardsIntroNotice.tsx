import { useEffect } from 'react'
import { Check, LoaderCircle, SlidersHorizontal, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isWorktreeCardStyleInSettings,
  selectSavedWorktreeCardStyle
} from '@/store/appearance/worktree-card-style'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeCardsIntroChoice } from '@/store/slices/ui/ui-slice-contract-contextual'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { trackWorktreeCardsIntroAction } from './worktree-card-style-telemetry'
import { keepNewWorktreeCards, useWorktreeCardsKeepPending } from './worktree-cards-intro-keep'
import { WorktreeCardStyleTiles, type WorktreeCardStyleTilesMode } from './WorktreeCardStyleTiles'
import { WorktreeCardDisplayTiles } from './WorktreeCardDisplayTiles'
import { WorktreeCardsIntroPanel } from './WorktreeCardsIntroPanel'
import { selectWorktreeCardIdentityScope } from './worktree-card-identity-scope'

const KEPT_HINT_MS = 8000

type IntroNoticeState =
  | {
      kind: 'style-upgrade'
      mode: WorktreeCardStyleTilesMode
      choice: WorktreeCardsIntroChoice
    }
  | {
      kind: 'minimal-display'
    }

/**
 * Opens once for:
 * - Existing Classic users (Classic vs Minimal + live card display toggles)
 * - Existing PR focused users (PR focused vs Minimal + live card display toggles)
 * - New Minimal-only users after their first agent run (live card display toggles only; no style choice)
 */
function useWorktreeCardsIntroNotice(): IntroNoticeState | null {
  // Why no hydration check: the flags default to true until persisted values arrive.
  const classicSeen = useAppStoreKey('worktreeCardsIntroNoticeSeen')
  const v2Seen = useAppStoreKey('worktreeCardsV2IntroNoticeSeen')
  const minimalDisplaySeen = useAppStoreKey('worktreeCardsMinimalDisplayIntroSeen')
  const savedStyle = useAppStoreKey('settings', (settings) =>
    settings ? selectSavedWorktreeCardStyle(settings) : null
  )
  const canSwitchCardStyle = useAppStoreKey('settings', (settings) =>
    settings ? isWorktreeCardStyleInSettings(settings) : null
  )
  const hasProjects = useAppStore((s) => s.repos.length > 0 || selectFolderWorkspaces(s).length > 0)
  const hasRanAgent = useAppStoreFields(
    ['agentStatusByPaneKey', 'settings'],
    ({ agentStatusByPaneKey, settings }) =>
      agentStatusByPaneKey.size > 0 ||
      settings?.telemetry?.protectedMilestones?.firstAgentInteractionDay !== undefined
  )
  const choice = useAppStoreKey('worktreeCardsIntroChoice')
  const minimalDisplayOpen = useAppStoreKey('worktreeCardsMinimalDisplayIntroOpen')

  useEffect(() => {
    // Why skip paired web clients: local defaults can land before the host's setting; the desktop window decides.
    if (savedStyle === null || canSwitchCardStyle === null || isPairedWebClientWindow()) {
      return
    }
    const store = useAppStore.getState()
    if (savedStyle === 'v2') {
      if (!store.worktreeCardsIntroNoticeSeen) {
        store.markWorktreeCardsIntroNoticeSeen()
      }
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      // Existing profiles already on v2 need nothing; new Minimal-only profiles wait for their first agent run.
      if (canSwitchCardStyle) {
        if (!store.worktreeCardsMinimalDisplayIntroSeen) {
          store.markWorktreeCardsMinimalDisplayIntroSeen()
        }
        return
      }
      if (!hasProjects || !hasRanAgent || store.worktreeCardsMinimalDisplayIntroSeen) {
        return
      }
      store.markWorktreeCardsMinimalDisplayIntroSeen()
      store.setWorktreeCardsMinimalDisplayIntroOpen(true)
      trackWorktreeCardsIntroAction('shown', 'v2', 'v2')
      return
    }
    if (!hasProjects) {
      return
    }
    if (savedStyle === 'classic') {
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      if (!store.worktreeCardsMinimalDisplayIntroSeen) {
        store.markWorktreeCardsMinimalDisplayIntroSeen()
      }
      if (store.worktreeCardsIntroNoticeSeen) {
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
    if (!store.worktreeCardsMinimalDisplayIntroSeen) {
      store.markWorktreeCardsMinimalDisplayIntroSeen()
    }
    if (store.worktreeCardsV2IntroNoticeSeen) {
      return
    }
    store.markWorktreeCardsV2IntroNoticeSeen()
    store.setWorktreeCardsIntroChoice('v2')
    trackWorktreeCardsIntroAction('shown', 'v2', 'v1')
  }, [
    classicSeen,
    v2Seen,
    minimalDisplaySeen,
    savedStyle,
    canSwitchCardStyle,
    hasProjects,
    hasRanAgent
  ])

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

  useEffect(() => {
    // Why: moving off Minimal while the display note is open answers it; switching back must not reopen it.
    if (minimalDisplayOpen && savedStyle !== null && (savedStyle !== 'v2' || canSwitchCardStyle)) {
      useAppStore.getState().setWorktreeCardsMinimalDisplayIntroOpen(false)
    }
  }, [minimalDisplayOpen, savedStyle, canSwitchCardStyle])

  if (savedStyle === null) {
    return null
  }
  if (savedStyle === 'v2') {
    return minimalDisplayOpen && !canSwitchCardStyle ? { kind: 'minimal-display' } : null
  }
  if (choice === null) {
    return null
  }
  return {
    kind: 'style-upgrade',
    mode: savedStyle === 'v1' ? 'v1-to-v2' : 'classic-to-v2',
    choice
  }
}

const HEADING_ID = 'worktree-cards-intro-notice-heading'

export function WorktreeCardsIntroNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const notice = useWorktreeCardsIntroNotice()
  const saving = useWorktreeCardsKeepPending()
  const identityScope = useAppStore(selectWorktreeCardIdentityScope)

  if (notice === null) {
    return null
  }

  const store = useAppStore.getState

  if (notice.kind === 'minimal-display') {
    const finish = (showHint: boolean): void => {
      store().setWorktreeCardsMinimalDisplayIntroOpen(false)
      if (showHint) {
        trackWorktreeCardsIntroAction('kept', 'v2', 'v2')
        store().setWorktreeCardsIntroKeptHintOpen(true)
        return
      }
      trackWorktreeCardsIntroAction('dismissed', 'v2', 'v2')
      toast(
        t(
          'sidebar.worktreeCardsIntroNotice.minimalLaterToast',
          'Customize cards any time from Workspace options › Card display'
        )
      )
    }

    const body =
      identityScope === 'folder'
        ? t(
            'sidebar.worktreeCardsIntroNotice.minimalBodyFolder',
            'Pick which details show on your workspace cards — like agent statuses, folder paths, ports, or notes.'
          )
        : identityScope === 'both'
          ? t(
              'sidebar.worktreeCardsIntroNotice.minimalBodyMixed',
              'Pick which details show on your workspace cards — like agent statuses, PRs, or paths.'
            )
          : t(
              'sidebar.worktreeCardsIntroNotice.minimalBodyGit',
              'Pick which details show on your workspace cards — like agent statuses, PRs, or branch names.'
            )

    return (
      <WorktreeCardsIntroPanel labelledBy={HEADING_ID} onEscape={() => finish(false)}>
        <div className="flex items-start justify-between gap-2">
          <p
            id={HEADING_ID}
            className="min-w-0 flex-1 text-[13px] font-semibold leading-snug tracking-[-0.01em]"
          >
            {t('sidebar.worktreeCardsIntroNotice.minimalTitle', 'Customize your cards')}
          </p>
          <Button
            variant="muted-field-icon"
            size="icon-xs"
            className="-mt-0.5 -mr-1 shrink-0"
            onClick={() => finish(false)}
            aria-label={t('sidebar.worktreeCardsIntroNotice.dismiss', 'Not now')}
          >
            <X className="size-3.5" />
          </Button>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground dark:text-foreground/75">
          {body}
        </p>
        <WorktreeCardDisplayTiles identityScope={identityScope} />
        <div className="mt-3.5 flex items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => finish(true)}
            className="-ml-1.5 inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground dark:text-foreground/70 dark:hover:bg-foreground/[0.08] dark:hover:text-foreground"
          >
            <SlidersHorizontal aria-hidden="true" className="size-3 shrink-0" />
            <span>
              {t(
                'auto.components.sidebar.SidebarWorkspaceOptionsMenu.9919ae1082',
                'Workspace options'
              )}
            </span>
          </button>
          <Button size="toolbar" className="shrink-0" onClick={() => finish(true)}>
            {t('sidebar.worktreeCardsIntroNotice.gotIt', 'Got it')}
          </Button>
        </div>
      </WorktreeCardsIntroPanel>
    )
  }

  const { mode, choice } = notice
  const isV1Upgrade = mode === 'v1-to-v2'
  const fromStyle = isV1Upgrade ? 'v1' : 'classic'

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
        'Try Minimal cards any time from Workspace options › Card style'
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
        <p
          id={HEADING_ID}
          className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug tracking-[-0.012em]"
        >
          {isV1Upgrade
            ? t('sidebar.worktreeCardsIntroNotice.v1Title', 'Meet Minimal cards')
            : t('sidebar.worktreeCardsIntroNotice.classicTitle', 'Try Minimal cards')}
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
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground dark:text-foreground/70">
        {isV1Upgrade
          ? t(
              'sidebar.worktreeCardsIntroNotice.v1Body',
              'A lighter take on PR focused, previewing live. Compare styles or tailor card details.'
            )
          : t(
              'sidebar.worktreeCardsIntroNotice.classicBody',
              'Previewing live in your sidebar. Compare with Classic, or pick what each card shows.'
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
          trackWorktreeCardsIntroAction('flipped', next, fromStyle)
          store().setWorktreeCardsIntroChoice(next)
        }}
      />
      <WorktreeCardDisplayTiles identityScope={identityScope} disabled={saving} />
      <div className="mt-3.5 flex items-center justify-between gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground dark:text-foreground/70">
          <SlidersHorizontal aria-hidden="true" className="size-3 shrink-0" />
          <span>
            {t(
              'auto.components.sidebar.SidebarWorkspaceOptionsMenu.9919ae1082',
              'Workspace options'
            )}
          </span>
        </span>
        {choice === 'v2' ? (
          // Why aria-disabled, not disabled: the pressed button keeps focus while the save runs.
          <Button
            size="toolbar"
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
              {t('sidebar.worktreeCardsIntroNotice.keepMinimal', 'Keep Minimal')}
            </span>
          </Button>
        ) : (
          <Button size="toolbar" className="shrink-0" onClick={keepCurrent}>
            {isV1Upgrade
              ? t('sidebar.worktreeCardsIntroNotice.keepPrFocused', 'Keep PR focused')
              : t('sidebar.worktreeCardsIntroNotice.keepClassic', 'Keep Classic')}
          </Button>
        )}
      </div>
    </WorktreeCardsIntroPanel>
  )
}

/** Shown under Workspace options once someone finishes the card intro, so they know where to adjust it later. */
export function WorktreeCardsKeptHintContent(): React.JSX.Element {
  const t = useTranslate()
  const showCardStyle = useAppStoreKey('settings', isWorktreeCardStyleInSettings)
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
      className="w-60 cursor-default"
      onOpenAutoFocus={(event) => event.preventDefault()}
      onClick={close}
    >
      <PopoverArrow tone="inverted" />
      <div className="flex items-center gap-1.5 font-semibold">
        <Check aria-hidden="true" className="size-3.5 shrink-0" />
        {showCardStyle
          ? t('sidebar.worktreeCardsIntroNotice.keptTitleMinimal', 'Minimal cards are on')
          : t('sidebar.worktreeCardsIntroNotice.keptTitleDisplay', 'Customize cards anytime')}
      </div>
      <p className="mt-0.5 pl-5 leading-snug opacity-75">
        {showCardStyle
          ? t(
              'sidebar.worktreeCardsIntroNotice.keptBodyWithStyle',
              'Change Card style or Card display here anytime.'
            )
          : t(
              'sidebar.worktreeCardsIntroNotice.keptBodyDisplayOnly',
              'Choose what appears under Card display here.'
            )}
      </p>
    </PopoverContent>
  )
}
