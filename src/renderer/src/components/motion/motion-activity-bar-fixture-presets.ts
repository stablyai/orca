import type { PluginMotionPresetRegistration } from '#shared/plugins/artifacts/plugin-motion-preset-artifact'
import type { MotionTargetId } from '#shared/motion/motion-presets'
import type { MotionPresetSelection } from '#shared/motion/motion-settings-types'

export const MAGNETIC_PRESET_ID = 'plugin:local.magnetic-motion/magnetic-slide'

export const MAGNETIC_REGISTRATION: PluginMotionPresetRegistration = {
  id: MAGNETIC_PRESET_ID,
  pluginKey: 'local.magnetic-motion',
  pluginName: 'Magnetic Motion',
  label: 'Magnetic slide',
  revision: 'fixture',
  targets: ['rightSidebar.activityBar', 'chat.rightSidebarSegments'],
  events: {
    switch: {
      kind: 'slide-magnetic',
      durationMs: 320,
      easing: 'out-cubic',
      stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 },
      indicator: {
        fill: 'token:--color-pill-active-bg',
        radius: 'md',
        glow: { color: 'token:--color-pill-active-bg', spreadPx: 12, opacity: 0.35 },
        fade: { fromOpacity: 0.55, toOpacity: 1 }
      },
      icon: { scale: { from: 1, to: 1 }, opacity: { from: 1, to: 1 } }
    },
    press: { kind: 'press-scale', scale: 0.97, durationMs: 90, easing: 'out-cubic' },
    hover: {
      kind: 'glow',
      color: 'token:--color-pill-active-bg',
      opacity: 0.22,
      durationMs: 120,
      easing: 'out-cubic'
    }
  }
}

const unknownKindRegistration: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: 'plugin:local.magnetic-motion/unknown-kind',
  events: {
    switch: { kind: 'slide-magnetic', durationMs: 320, easing: 'out-cubic' }
  }
}
Reflect.set(unknownKindRegistration.events, 'switch', {
  ...unknownKindRegistration.events.switch,
  kind: 'not-a-host-kind'
})

export const UNKNOWN_KIND_REGISTRATION: PluginMotionPresetRegistration = unknownKindRegistration

export const ICON_MOTION_PRESET_ID = 'plugin:local.magnetic-motion/icon-motion'
export const ICON_MOTION_REGISTRATION: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: ICON_MOTION_PRESET_ID,
  label: 'Icon motion',
  events: {
    ...MAGNETIC_REGISTRATION.events,
    switch: {
      kind: 'slide-magnetic',
      durationMs: 600,
      easing: 'out-cubic',
      stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 },
      indicator: {
        fill: 'token:--color-pill-active-bg',
        radius: 'md',
        fade: { fromOpacity: 0.55, toOpacity: 1 }
      },
      icon: { scale: { from: 0.85, to: 1.1 }, opacity: { from: 0.5, to: 1 } }
    }
  }
}

export const GLOW_SWITCH_PRESET_ID = 'plugin:local.magnetic-motion/glow-switch'
export const GLOW_SWITCH_REGISTRATION: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: GLOW_SWITCH_PRESET_ID,
  label: 'Glow switch',
  events: {
    switch: {
      kind: 'glow',
      durationMs: 300,
      easing: 'out-cubic',
      color: 'token:--color-pill-active-bg',
      opacity: 0.5,
      spreadPx: 16
    }
  }
}

export const PRESS_ONLY_PRESET_ID = 'plugin:local.magnetic-motion/press-only'
export const PRESS_ONLY_REGISTRATION: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: PRESS_ONLY_PRESET_ID,
  label: 'Press only',
  events: {
    press: { kind: 'press-scale', scale: 0.97, durationMs: 90, easing: 'out-cubic' }
  }
}

export const HOVER_ONLY_PRESET_ID = 'plugin:local.magnetic-motion/hover-only'
export const HOVER_ONLY_REGISTRATION: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: HOVER_ONLY_PRESET_ID,
  label: 'Hover only',
  events: {
    hover: {
      kind: 'glow',
      color: 'token:--color-pill-active-bg',
      opacity: 0.22,
      durationMs: 120,
      easing: 'out-cubic'
    }
  }
}

export const SELECT_MAGNETIC_BOTH: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'rightSidebar.activityBar': MAGNETIC_PRESET_ID,
  'chat.rightSidebarSegments': MAGNETIC_PRESET_ID
}

export const SELECT_ICON_MOTION: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'chat.rightSidebarSegments': ICON_MOTION_PRESET_ID
}

export const SELECT_GLOW_SWITCH: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'chat.rightSidebarSegments': GLOW_SWITCH_PRESET_ID
}

export const SELECT_PRESS_ONLY: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'chat.rightSidebarSegments': PRESS_ONLY_PRESET_ID
}

export const SELECT_HOVER_ONLY: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'chat.rightSidebarSegments': HOVER_ONLY_PRESET_ID
}
