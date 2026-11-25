import { useRef } from 'react'
import { cn } from '@/lib/class-names'
import { RunActionButton } from '../run-actions/RunActionButton'
import { TabBarQuickCommandsButton } from '../tab-bar/quick-commands/TabBarQuickCommandsButton'
import { CloudWorkspaceOwnerChangedChip } from '../cloud-workspaces/CloudWorkspaceOwnerChangedChip'
import { TabGroupPaneActionsMenu } from './panel/TabGroupPaneActionsMenu'

/** The attached tab strip's trailing actions: owner-change chip and Run, quick commands, pane menu. */
export function TabGroupActionChrome({
  worktreeId,
  groupId,
  isFocused,
  hasSplitGroups,
  onCloseGroup
}: {
  worktreeId: string
  groupId: string
  isFocused: boolean
  hasSplitGroups: boolean
  onCloseGroup: React.ComponentProps<typeof TabGroupPaneActionsMenu>['onCloseGroup']
}): React.JSX.Element {
  const quickCommandsSlotRef = useRef<HTMLDivElement>(null)
  // Why: actions hide before the tab bar's floor is reached; min-w-0 + clipping is only a backstop so reserved spacers stay clear.
  const actionChromeClassName = cn(
    'flex min-w-0 items-center gap-0.5 overflow-hidden pl-1.5 pr-0.5 transition-opacity duration-150',
    !isFocused && 'opacity-50 hover:opacity-100 focus-within:opacity-100'
  )
  return (
    <div
      className={actionChromeClassName}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      {/* Why: drop an action whole (and from Tab order) once it can't fit beside the tab floor and "+", never leave a clipped focus target.
          163 = 40 tab + 36 "+" + 8 padding + 47 widest collapsed quick-command trigger + 2 gap + 28 pane actions + 2 sub-pixel slack; 114 = 40 + 36 + 8 + 28 + 2.
          A pinned bot Home beside other tabs adds a second 40px floor, so each threshold moves up 40 (203 and 154).
          Narrow strips park it invisible at the pane's top-right edge instead of display:none, so the shortcut menu still has an anchor rect. */}
      {/* One W-number and Run button per workspace: in the focused split, or the only group.
          Dropped with quick commands in narrow strips so they never clip. */}
      {!hasSplitGroups || isFocused ? (
        <div className="contents @max-[163px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:hidden">
          <CloudWorkspaceOwnerChangedChip worktreeId={worktreeId} />
          <RunActionButton worktreeId={worktreeId} />
        </div>
      ) : null}
      <div
        ref={quickCommandsSlotRef}
        className="contents @max-[163px]/tab-strip:invisible @max-[163px]/tab-strip:absolute @max-[163px]/tab-strip:end-0 @max-[163px]/tab-strip:top-0 @max-[163px]/tab-strip:block group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:invisible group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:absolute group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:end-0 group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:top-0 group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:block"
      >
        <TabBarQuickCommandsButton
          worktreeId={worktreeId}
          groupId={groupId}
          isFocused={isFocused}
        />
      </div>
      {hasSplitGroups ? (
        <div className="contents @max-[114px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[154px]/tab-strip:hidden">
          <TabGroupPaneActionsMenu
            isFocused={isFocused}
            onCloseGroup={onCloseGroup}
            worktreeId={worktreeId}
            groupId={groupId}
            quickCommandsSlotRef={quickCommandsSlotRef}
          />
        </div>
      ) : null}
    </div>
  )
}
