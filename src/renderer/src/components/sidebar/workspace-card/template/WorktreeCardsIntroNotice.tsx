import { Suspense, useEffect } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Check } from 'lucide-react'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isWorktreeCardStyleInSettings } from '@/store/appearance/worktree-card-style'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

// Defer @floating-ui/dom, intro hook, and tile controls together until an intro is open or still unseen.
const WorktreeCardsIntroNoticeBody = lazyWithRetry(
  () =>
    import('./WorktreeCardsIntroNoticeBody').then((module) => ({
      default: module.WorktreeCardsIntroNoticeBody
    })),
  { reloadKey: 'worktree-cards-intro-notice-body' }
)

const KEPT_HINT_MS = 8000

export function WorktreeCardsIntroNotice(): React.JSX.Element | null {
  const needsIntroNotice = useAppStoreFields(
    [
      'worktreeCardsIntroNoticeSeen',
      'worktreeCardsV2IntroNoticeSeen',
      'worktreeCardsMinimalDisplayIntroSeen',
      'worktreeCardsIntroChoice',
      'worktreeCardsMinimalDisplayIntroOpen',
      'repos',
      'folderWorkspaces'
    ],
    (s) =>
      s.worktreeCardsIntroChoice !== null ||
      s.worktreeCardsMinimalDisplayIntroOpen ||
      !s.worktreeCardsIntroNoticeSeen ||
      !s.worktreeCardsV2IntroNoticeSeen ||
      // New profiles start with only this unseen, and it waits for projects (useWorktreeCardsIntroNotice).
      (!s.worktreeCardsMinimalDisplayIntroSeen &&
        (s.repos.length > 0 || selectFolderWorkspaces(s).length > 0))
  )

  if (!needsIntroNotice) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <WorktreeCardsIntroNoticeBody />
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
