import { defineFixture } from '@/component-fixtures/component-fixture'
import {
  applyMotionFixtureState,
  BOT_ITEMS,
  botBar,
  clickWithMotionEvidence,
  FLEET_MONITOR_ITEM,
  MotionBar,
  rapidMotionSwitchEvidence,
  recordMotionEvidence,
  REPO_ITEMS,
  resizeMotionEvidence,
  sampleMotionAnimations
} from './motion-activity-bar-fixture-harness'
import {
  GLOW_SWITCH_REGISTRATION,
  HOVER_ONLY_REGISTRATION,
  ICON_MOTION_REGISTRATION,
  MAGNETIC_PRESET_ID,
  MAGNETIC_REGISTRATION,
  PRESS_ONLY_REGISTRATION,
  SELECT_GLOW_SWITCH,
  SELECT_HOVER_ONLY,
  SELECT_ICON_MOTION,
  SELECT_MAGNETIC_BOTH,
  SELECT_PRESS_ONLY,
  UNKNOWN_KIND_REGISTRATION
} from './motion-activity-bar-fixture-presets'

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

export const chatSegmentsMagneticIconMotion = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([ICON_MOTION_REGISTRATION], SELECT_ICON_MOTION)
})

export const chatSegmentsGlowSwitch = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([GLOW_SWITCH_REGISTRATION], SELECT_GLOW_SWITCH),
  interact: (frame) => clickWithMotionEvidence(frame, 'bot-connectors')
})

export const chatSegmentsPressOnly = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([PRESS_ONLY_REGISTRATION], SELECT_PRESS_ONLY)
})

export const chatSegmentsHoverOnly = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([HOVER_ONLY_REGISTRATION], SELECT_HOVER_ONLY)
})

async function motionCleanupEvidence(frame: HTMLElement): Promise<void> {
  const button = frame.querySelector<HTMLButtonElement>('[data-activity-item-id="bot-connectors"]')
  if (!button) {
    return
  }
  button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  button.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
  await new Promise((resolve) => setTimeout(resolve, 40))
  const before = sampleMotionAnimations(frame)
  const beforeBoxShadow = window.getComputedStyle(button).boxShadow
  applyMotionFixtureState([], SELECT_MAGNETIC_BOTH)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await new Promise((resolve) => setTimeout(resolve, 80))
  recordMotionEvidence({
    cleanup: {
      before,
      after: sampleMotionAnimations(frame),
      beforeBoxShadow,
      afterBoxShadow: window.getComputedStyle(button).boxShadow
    }
  })
}

export const chatSegmentsMagneticCleanup = defineFixture({
  width: 460,
  render: () => botBar('bot-activity'),
  setup: () => applyMotionFixtureState([MAGNETIC_REGISTRATION], SELECT_MAGNETIC_BOTH),
  interact: motionCleanupEvidence
})
