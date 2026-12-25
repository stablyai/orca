import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetReportedMotionPresetDiagnostics,
  resolveMotionPresetSelection,
  resolveSelectedMotionPreset,
  type ResolvedMotionPreset
} from './motion-preset-registry'
import type { PluginMotionPresetRegistration } from '../../../../shared/plugins/artifacts/plugin-motion-preset-artifact'
import { MOTION_TARGET_IDS } from '../../../../shared/motion/motion-presets'

const REGISTRATION: PluginMotionPresetRegistration = {
  id: 'plugin:samples.demo/aurora',
  pluginKey: 'samples.demo',
  pluginName: 'Demo',
  label: 'Aurora',
  revision: 'r1',
  targets: ['rightSidebar.activityBar'],
  events: {
    switch: {
      kind: 'fade',
      durationMs: 200,
      easing: 'out-cubic',
      fromOpacity: 0.5,
      toOpacity: 1
    }
  }
}

beforeEach(() => {
  resetReportedMotionPresetDiagnostics()
})

describe('motion preset selection resolution', () => {
  it('keeps the official default when nothing is selected', () => {
    for (const targetId of MOTION_TARGET_IDS) {
      expect(
        resolveMotionPresetSelection({
          targetId,
          selection: undefined,
          registrations: [REGISTRATION]
        })
      ).toEqual({ resolved: null, diagnostic: null })
      expect(
        resolveMotionPresetSelection({ targetId, selection: 'none', registrations: [REGISTRATION] })
      ).toEqual({ resolved: null, diagnostic: null })
    }
  })

  it('resolves an explicitly selected plugin preset for its target', () => {
    const result: ResolvedMotionPreset | null = resolveSelectedMotionPreset({
      targetId: 'rightSidebar.activityBar',
      selection: 'plugin:samples.demo/aurora',
      registrations: [REGISTRATION],
      warn: vi.fn()
    })
    expect(result).toMatchObject({
      presetId: 'plugin:samples.demo/aurora',
      preset: { kind: 'fade', durationMs: 200, easing: 'out-cubic' },
      registration: REGISTRATION
    })
  })

  it('falls back to the official default and logs once when the plugin or preset is gone', () => {
    const warn = vi.fn()
    for (const selection of [
      'plugin:samples.removed/aurora',
      'plugin:samples.removed/aurora'
    ] as const) {
      expect(
        resolveSelectedMotionPreset({
          targetId: 'rightSidebar.activityBar',
          selection,
          registrations: [],
          warn
        })
      ).toBeNull()
    }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('[motion]')
    expect(warn.mock.calls[0]?.[0]).toContain('unavailable')
    const pure = resolveMotionPresetSelection({
      targetId: 'rightSidebar.activityBar',
      selection: 'plugin:samples.removed/aurora',
      registrations: []
    })
    expect(pure.resolved).toBeNull()
    expect(pure.diagnostic).toContain('using the official Orca default')
  })

  it('falls back when the selected preset does not target this row or lacks a switch effect', () => {
    expect(
      resolveMotionPresetSelection({
        targetId: 'chat.rightSidebarSegments',
        selection: REGISTRATION.id,
        registrations: [REGISTRATION]
      })
    ).toMatchObject({ resolved: null, diagnostic: expect.stringContaining('does not target') })

    const withoutSwitch: PluginMotionPresetRegistration = {
      ...REGISTRATION,
      events: { press: { kind: 'press-scale', scale: 0.97, durationMs: 90, easing: 'out-cubic' } }
    }
    expect(
      resolveMotionPresetSelection({
        targetId: 'rightSidebar.activityBar',
        selection: REGISTRATION.id,
        registrations: [withoutSwitch]
      })
    ).toMatchObject({ resolved: null, diagnostic: expect.stringContaining('no switch effect') })
  })
})
