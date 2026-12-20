import { useCallback, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { cn } from '@/lib/class-names'
import { TabBarQuickCommandsButton } from '../../tab-bar/quick-commands/TabBarQuickCommandsButton'
import { TabGroupMaximizeButton } from './TabGroupMaximizeButton'
import { TabGroupPaneActionsMenu } from './TabGroupPaneActionsMenu'

const QUICK_COMMANDS_SLOT_CLASS =
  'contents @max-[163px]/tab-strip:invisible @max-[163px]/tab-strip:absolute @max-[163px]/tab-strip:end-0 @max-[163px]/tab-strip:top-0 @max-[163px]/tab-strip:block group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:invisible group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:absolute group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:end-0 group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:top-0 group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:block'

const MAXIMIZE_BUTTON_SLOT_CLASS =
  'contents @max-[140px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[180px]/tab-strip:hidden'

const PANE_ACTIONS_SINGLE_SLOT_CLASS =
  'contents group-has-[[data-quick-commands-trigger]]/strip-actions:hidden group-has-[[data-quick-commands-trigger]]/strip-actions:@max-[163px]/tab-strip:contents group-has-[[data-quick-commands-trigger]]/strip-actions:group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:contents'

type TabGroupStripActionsProps = {
  worktreeId: string
  groupId: string
  isFocused: boolean
  hasSplitGroups: boolean
  isMaximizedGroup?: boolean
  onCloseGroup?: () => void
}

export function TabGroupStripActions({
  worktreeId,
  groupId,
  isFocused,
  hasSplitGroups,
  isMaximizedGroup = false,
  onCloseGroup
}: TabGroupStripActionsProps): React.JSX.Element {
  const quickCommandsSlotRef = useRef<HTMLDivElement>(null)
  const paneActionsSlotRef = useRef<HTMLDivElement>(null)
  const [paneActionsOpen, setPaneActionsOpen] = useState(false)
  const canOpenPaneActions = useCallback((): boolean => {
    const trigger = paneActionsSlotRef.current?.querySelector('[data-pane-actions-menu-trigger]')
    return trigger != null && trigger.checkVisibility?.() !== false
  }, [])
  const repoCandidate =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? null : getRepoIdFromWorktreeId(worktreeId)
  const hasQuickCommandsTarget = useAppStoreKey('repos', (repos) =>
    repoCandidate ? getIndexedReposById(repos, repoCandidate).length > 0 : false
  )

  return (
    <div
      className={cn(
        'group/strip-actions my-auto flex min-w-0 items-center gap-0.5 overflow-hidden pl-1.5 pr-0.5 transition-opacity duration-150 motion-reduce:transition-none',
        hasSplitGroups &&
          !isMaximizedGroup &&
          !isFocused &&
          'opacity-(--strip-unfocused-actions-opacity) hover:opacity-100 focus-within:opacity-100'
      )}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      {/* Why: drop an action whole once it cannot fit beside the tab floor. */}
      {repoCandidate !== null ? (
        <div ref={quickCommandsSlotRef} className={QUICK_COMMANDS_SLOT_CLASS}>
          <TabBarQuickCommandsButton
            worktreeId={worktreeId}
            groupId={groupId}
            isFocused={isFocused}
            overflowMenuOpen={paneActionsOpen}
            onOverflowMenuOpenChange={setPaneActionsOpen}
            canOpenOverflowMenu={canOpenPaneActions}
          />
        </div>
      ) : null}
      {hasSplitGroups ? (
        <div className={isMaximizedGroup ? 'contents' : MAXIMIZE_BUTTON_SLOT_CLASS}>
          <TabGroupMaximizeButton
            worktreeId={worktreeId}
            groupId={groupId}
            isMaximized={isMaximizedGroup}
          />
        </div>
      ) : null}
      {hasSplitGroups || hasQuickCommandsTarget ? (
        <div
          ref={paneActionsSlotRef}
          className="contents @max-[114px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[154px]/tab-strip:hidden"
        >
          <div className={hasSplitGroups ? 'contents' : PANE_ACTIONS_SINGLE_SLOT_CLASS}>
            <TabGroupPaneActionsMenu
              isFocused={isFocused}
              onCloseGroup={hasSplitGroups ? onCloseGroup : undefined}
              hasQuickCommandsTarget={hasQuickCommandsTarget}
              open={paneActionsOpen}
              onOpenChange={setPaneActionsOpen}
              worktreeId={worktreeId}
              groupId={groupId}
              quickCommandsSlotRef={quickCommandsSlotRef}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
