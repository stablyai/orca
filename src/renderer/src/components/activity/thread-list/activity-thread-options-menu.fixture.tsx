import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ActivityThreadOptionsMenu } from './activity-thread-options-menu'

function menu(needsYouOnly: boolean) {
  return (
    <div className="flex min-h-[420px] items-start bg-background p-2 text-foreground">
      <ActivityThreadOptionsMenu
        groupBy="status"
        onGroupByChange={() => {}}
        compactMode={false}
        showChildAgents={false}
        hasUnreadThreads
        hasCompletedThreads
        onCompactModeChange={() => {}}
        onShowChildAgentsChange={() => {}}
        onMarkAllThreadsRead={() => {}}
        onClearCompleted={() => {}}
        unreadOnly={false}
        onUnreadOnlyChange={() => {}}
        needsYouOnly={needsYouOnly}
        onNeedsYouOnlyChange={() => {}}
      />
    </div>
  )
}

const openMenu = (frame: HTMLElement): void => {
  frame
    .querySelector('button')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
}

export const off = defineFixture({
  width: 360,
  render: () => menu(false),
  interact: openMenu
})

export const on = defineFixture({
  width: 360,
  render: () => menu(true),
  interact: openMenu
})
