import { DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import type { ActiveRightSidebarTab } from '#shared/ui-chrome/ui-chrome-types'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { ActivityBarItem } from '@/components/right-sidebar/activity-bar/activity-bar-buttons'
import {
  applyMotionFixtureState,
  BOT_ITEMS,
  MotionBar
} from './motion-activity-bar-fixture-harness'
import { MAGNETIC_REGISTRATION, SELECT_MAGNETIC_BOTH } from './motion-activity-bar-fixture-presets'

function DraggableMotionBar({
  width,
  activeTab,
  items,
  isBotPage = false
}: {
  width: number
  activeTab: ActiveRightSidebarTab
  items: ActivityBarItem[]
  isBotPage?: boolean
}): React.JSX.Element {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  return (
    <DndContext sensors={sensors} onDragEnd={() => {}}>
      <MotionBar width={width} activeTab={activeTab} items={items} isBotPage={isBotPage} />
    </DndContext>
  )
}

export const chatSegmentsMagneticDragPress = defineFixture({
  width: 500,
  render: () => (
    <DraggableMotionBar width={480} activeTab="bot-activity" items={BOT_ITEMS} isBotPage />
  ),
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH)
})
