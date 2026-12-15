import { Suspense, useEffect } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Check, LoaderCircle, SlidersHorizontal, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWorktreeCardStyleInSettings } from '@/store/appearance/worktree-card-style'
import { trackWorktreeCardsIntroAction } from './worktree-card-style-telemetry'
import { keepNewWorktreeCards, useWorktreeCardsKeepPending } from './worktree-cards-intro-keep'
import { selectWorktreeCardIdentityScope } from './worktree-card-identity-scope'
import { useWorktreeCardsIntroNotice } from './use-worktree-cards-intro-notice'

// Defer @floating-ui/dom and intro panel tiles until the rare first-run intro notice actually opens.
const WorktreeCardsIntroPanel = lazyWithRetry(
  () =>
    import('./WorktreeCardsIntroPanel').then((module) => ({
      default: module.WorktreeCardsIntroPanel
    })),
  { reloadKey: 'worktree-cards-intro-panel' }
)
const WorktreeCardStyleTiles = lazyWithRetry(
  () =>
    import('./WorktreeCardStyleTiles').then((module) => ({
      default: module.WorktreeCardStyleTiles
    })),
  { reloadKey: 'worktree-card-style-tiles' }
)
const WorktreeCardDisplayTiles = lazyWithRetry(
  () =>
    import('./WorktreeCardDisplayTiles').then((module) => ({
      default: module.WorktreeCardDisplayTiles
    })),
  { reloadKey: 'worktree-card-display-tiles' }
)

const KEPT_HINT_MS = 8000

const HEADING_ID = 'worktree-cards-intro-notice-heading'

export function WorktreeCardsIntroNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const notice = useWorktreeCardsIntroNotice()
  const saving = useWorktreeCardsKeepPending()
  const identityScope = useAppStore((s) => (notice ? selectWorktreeCardIdentityScope(s) : 'branch'))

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
      <Suspense fallback={null}>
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
      </Suspense>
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
    <Suspense fallback={null}>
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
    </Suspense>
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
