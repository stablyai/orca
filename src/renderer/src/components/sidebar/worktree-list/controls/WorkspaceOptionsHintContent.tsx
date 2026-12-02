import { useEffect } from 'react'
import { Check } from 'lucide-react'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

const POINTER_MS = 8000

const close = (): void => useAppStore.getState().setWorkspaceOptionsHint(null)

export default function WorkspaceOptionsHintContent({
  hint
}: {
  hint: NonNullable<AppState['workspaceOptionsHint']>
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    hint === 'cards-kept'
      ? t('sidebar.worktreeCardsIntroNotice.keptTitle', 'New cards are on')
      : t('sidebar.defaultBranchHiddenNotice.shownTitle', 'Showing default branch')
  const body =
    hint === 'cards-kept'
      ? t('sidebar.worktreeCardsIntroNotice.keptBody', 'Change it here, under Card style.')
      : t('sidebar.defaultBranchHiddenNotice.shownBody', 'Hide it again here, under Filters.')
  useEffect(() => {
    const timer = window.setTimeout(close, POINTER_MS)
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
        {title}
      </div>
      <p className="mt-0.5 pl-5 leading-snug opacity-70">{body}</p>
    </PopoverContent>
  )
}
