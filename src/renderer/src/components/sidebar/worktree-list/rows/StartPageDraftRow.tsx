import type { ComponentProps } from 'react'
import { SquarePen, X } from 'lucide-react'
import { discardStartPageDraft } from '@/components/start-page/start-page-drafts'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { StartPageState } from '@/store/slices/ui/start-page-state'
import { RowEndButton } from '../../threads/unified/RowEndButton'
import { ThreadRowFrame } from '../../threads/unified/ThreadRowFrame'

type Columns = Pick<ComponentProps<typeof ThreadRowFrame>, 'state' | 'mark' | 'agent'>

const PEN_UNDER_PROJECT_ICON: Columns = { state: <SquarePen className="size-3" /> }

/** A start page left with something typed: its pen under the project's icon, its text under the name. */
export function StartPageDraftRow({
  page,
  columns = PEN_UNDER_PROJECT_ICON
}: {
  page: StartPageState
  /** Another list's own columns before the text. */
  columns?: Columns
}): React.JSX.Element {
  const t = useTranslate()
  // Emptied while open, it keeps its row until it is left.
  const text = page.draft.text || t('startPage.newWorkspace', 'New workspace')
  const isOpen =
    useAppStoreKey('activeView', (activeView) => activeView === 'terminal') && page.shown
  const draft = t('threads.draft', 'Draft')
  return (
    <ThreadRowFrame
      label={[text, draft].join(', ')}
      title={text}
      selected={isOpen}
      onOpen={() => appStoreActions.showStartPage(page.id)}
      {...columns}
    >
      <div className="flex h-6.5 items-center gap-1.5">
        <span
          aria-hidden
          className="min-w-0 flex-1 truncate text-[13px] leading-tight text-foreground"
        >
          {text}
        </span>
        <span className="pointer-events-auto flex shrink-0">
          <RowEndButton
            label={t('threads.discardDraft', 'Discard draft')}
            icon={X}
            onPress={() => discardStartPageDraft(page.id, t)}
            time={
              <span className="text-right text-3xs leading-none text-muted-foreground/85">
                {draft}
              </span>
            }
          />
        </span>
      </div>
    </ThreadRowFrame>
  )
}
