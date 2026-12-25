import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  applyMotionFixtureState,
  BOT_ITEMS,
  botBar,
  clickWithMotionEvidence,
  FLEET_MONITOR_ITEM,
  MAGNETIC_PRESET_ID,
  MAGNETIC_REGISTRATION,
  MotionBar,
  rapidMotionSwitchEvidence,
  REPO_ITEMS,
  resizeMotionEvidence,
  SELECT_MAGNETIC_BOTH,
  UNKNOWN_KIND_REGISTRATION
} from './motion-activity-bar-fixture-harness'

export const motionDefaultSwitch = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  interact: (frame) => clickWithMotionEvidence(frame, 'bot-connectors')
})

export const chatSegmentsMagneticSwitch = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH),
  interact: (frame) => clickWithMotionEvidence(frame, 'bot-connectors')
})

export const repoActivityBarMagneticSwitch = defineFixture({
  width: 460,
  render: () => <MotionBar width={440} activeTab="explorer" items={REPO_ITEMS} />,
  setup: () =>
    applyMotionFixtureState([MAGNETIC_REGISTRATION], {
      'rightSidebar.activityBar': MAGNETIC_PRESET_ID
    }),
  interact: (frame) => clickWithMotionEvidence(frame, 'source-control')
})

export const chatSegmentsMagneticFleetMonitor = defineFixture({
  width: 480,
  render: () => botBar('bot-activity', [...BOT_ITEMS, FLEET_MONITOR_ITEM]),
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH),
  interact: (frame) =>
    clickWithMotionEvidence(frame, 'plugin:samples.fleet-monitor:panel', {
      fleetMonitorTitle: frame.querySelector(
        '[data-activity-item-id="plugin:samples.fleet-monitor:panel"]'
      )?.textContent
    })
})

export const chatSegmentsMagneticUnavailableFallback = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([], SELECT_MAGNETIC_BOTH),
  interact: (frame) => clickWithMotionEvidence(frame, 'bot-connectors')
})

export const chatSegmentsUnknownEffectFallback = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () =>
    applyMotionFixtureState([UNKNOWN_KIND_REGISTRATION], {
      'chat.rightSidebarSegments': UNKNOWN_KIND_REGISTRATION.id
    }),
  interact: (frame) => clickWithMotionEvidence(frame, 'bot-connectors')
})

export const chatSegmentsMagneticRapidSwitch = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH),
  interact: rapidMotionSwitchEvidence
})

export const narrowDefaultCompact = defineFixture({
  width: 260,
  render: () => <MotionBar width={220} activeTab="bot-connectors" items={BOT_ITEMS} isBotPage />
})

export const narrowMagneticCompact = defineFixture({
  width: 260,
  render: () => <MotionBar width={220} activeTab="bot-connectors" items={BOT_ITEMS} isBotPage />,
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH)
})

export const narrowOverflowCompact = defineFixture({
  width: 200,
  render: () => <MotionBar width={160} activeTab="bot-connectors" items={BOT_ITEMS} isBotPage />
})

export const chatSegmentsMagneticResize = defineFixture({
  width: 500,
  render: () => <MotionBar width={480} activeTab="bot-activity" items={BOT_ITEMS} isBotPage />,
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH),
  interact: resizeMotionEvidence
})
