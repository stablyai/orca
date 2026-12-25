import { MOTION_TARGETS, type MotionTargetId } from '../../../../shared/motion/motion-presets'

export const MOTION_ANCHOR_ATTRIBUTE = 'data-motion-anchor'
export const MOTION_INDICATOR_ATTRIBUTE = 'data-motion-indicator'
export const MOTION_ANCHOR_SELECTOR = `[${MOTION_ANCHOR_ATTRIBUTE}]`

export type MotionTargetAdapter = {
  id: MotionTargetId
  axis: 'horizontal' | 'vertical'
  anchorSelector: string
  indicatorAttribute: string
}

function createAdapter(id: MotionTargetId): MotionTargetAdapter {
  return {
    id,
    axis: MOTION_TARGETS[id].axis,
    anchorSelector: MOTION_ANCHOR_SELECTOR,
    indicatorAttribute: MOTION_INDICATOR_ATTRIBUTE
  }
}

const MOTION_TARGET_ADAPTERS: Record<MotionTargetId, MotionTargetAdapter> = {
  'rightSidebar.activityBar': createAdapter('rightSidebar.activityBar'),
  'chat.rightSidebarSegments': createAdapter('chat.rightSidebarSegments')
}

export function getMotionTargetAdapter(targetId: MotionTargetId): MotionTargetAdapter {
  return MOTION_TARGET_ADAPTERS[targetId]
}
