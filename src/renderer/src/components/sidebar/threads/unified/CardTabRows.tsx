import type { MouseEvent } from 'react'
import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorktreeCardController } from '../../workspace-card/controller/use-worktree-card-controller'
import { useStartPageFocused } from '../../use-start-page-focused'
import { CardRowFrame } from './CardRowFrame'
import { TabFace } from './TabFace'
import { ThreadRowTime } from './ThreadRowTime'
import { useCardTabActions } from './use-card-tab-actions'

/** The open tabs of a thread the user named, under that name. */
export function CardTabRows({
  card: {
    worktree,
    isActive,
    onSelectionGesture,
    isDeleting,
    agentActivityDisplayMode,
    compactCards
  },
  tabs
}: {
  card: WorktreeCardController
  tabs: readonly Tab[]
}): React.JSX.Element {
  const t = useTranslate()
  const actions = useCardTabActions(worktree.hostId)
  const startPageFocused = useStartPageFocused()
  const frontTabId = useAppStoreFieldsWhen(
    isActive && !startPageFocused,
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => selectActiveTabForWorktree(state, worktree.id)?.id,
    undefined
  )
  return (
    <>
      {tabs.map((tab) => (
        <TabFace key={tab.id} tab={tab}>
          {({ icon, title, mark }) => (
            <CardRowFrame
              layout="tab"
              icon={icon}
              title={title}
              selected={tab.id === frontTabId}
              onOpen={(event) => {
                if (isDeleting || onSelectionGesture?.(event, worktree)) {
                  event.preventDefault()
                  return
                }
                void actions.open(tab)
              }}
              end={
                <>
                  {mark}
                  <span className="group/close relative grid shrink-0 items-center justify-items-end">
                    <span className="pointer-events-none flex [grid-area:1/1] group-hover/compact-agent-row:opacity-0 group-focus-within/close:opacity-0 [@media(hover:none)]:opacity-0">
                      <ThreadRowTime
                        at={tab.createdAt}
                        layout={
                          agentActivityDisplayMode === 'full' && !compactCards ? 'full' : 'title'
                        }
                      />
                    </span>
                    <button
                      type="button"
                      aria-label={t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')}
                      onClick={(event: MouseEvent) => {
                        event.stopPropagation()
                        // A second click could hit the next row after this one goes.
                        if (event.detail <= 1) {
                          void actions.close(tab)
                        }
                      }}
                      className="[grid-area:1/1] -me-[3px] inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground/70 hover:text-foreground can-hover:opacity-0 group-hover/compact-agent-row:opacity-100 focus:opacity-100"
                    >
                      <X className="size-3.5" />
                    </button>
                  </span>
                </>
              }
            />
          )}
        </TabFace>
      ))}
    </>
  )
}
