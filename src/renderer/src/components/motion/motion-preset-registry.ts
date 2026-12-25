import type { MotionPresetSpec, MotionTargetId } from '../../../../shared/motion/motion-presets'
import { parseMotionEffect } from '../../../../shared/motion/motion-effect-protocol'
import type { MotionPresetSelection } from '../../../../shared/motion/motion-settings-types'
import type { PluginMotionPresetRegistration } from '../../../../shared/plugins/artifacts/plugin-motion-preset-artifact'

export type ResolvedMotionPreset = {
  presetId: string
  preset: MotionPresetSpec
  registration?: PluginMotionPresetRegistration
}

export type MotionPresetResolution = {
  resolved: ResolvedMotionPreset | null
  diagnostic: string | null
}

const reportedDiagnostics = new Set<string>()

/** Resolves a per-target selection against the active plugin registrations; any miss is the default. */
export function resolveMotionPresetSelection({
  targetId,
  selection,
  registrations
}: {
  targetId: MotionTargetId
  selection: MotionPresetSelection | undefined
  registrations: readonly PluginMotionPresetRegistration[]
}): MotionPresetResolution {
  if (selection === undefined || selection === 'none') {
    return { resolved: null, diagnostic: null }
  }
  const registration = registrations.find((entry) => entry.id === selection)
  if (!registration) {
    return {
      resolved: null,
      diagnostic: `Motion preset "${selection}" for ${targetId} is unavailable; using the official Orca default.`
    }
  }
  if (!registration.targets.includes(targetId)) {
    return {
      resolved: null,
      diagnostic: `Motion preset "${selection}" does not target ${targetId}; using the official Orca default.`
    }
  }
  const switchEffect = registration.events.switch
  if (!switchEffect) {
    return {
      resolved: null,
      diagnostic: `Motion preset "${selection}" has no switch effect for ${targetId}; using the official Orca default.`
    }
  }
  const parsed = parseMotionEffect('switch', switchEffect, 'tolerant')
  if (!parsed.ok) {
    return {
      resolved: null,
      diagnostic: `Motion preset "${selection}" failed validation for ${targetId}; using the official Orca default.`
    }
  }
  return {
    resolved: {
      presetId: registration.id,
      preset: parsed.value,
      registration
    },
    diagnostic: null
  }
}

export function reportMotionPresetDiagnostic(
  targetId: MotionTargetId,
  selection: MotionPresetSelection,
  message: string,
  warn: (line: string) => void = console.warn
): void {
  const key = `${targetId}\0${selection}`
  if (reportedDiagnostics.has(key)) {
    return
  }
  reportedDiagnostics.add(key)
  warn(`[motion] ${message}`)
}

export function resolveSelectedMotionPreset({
  warn,
  ...input
}: {
  targetId: MotionTargetId
  selection: MotionPresetSelection | undefined
  registrations: readonly PluginMotionPresetRegistration[]
  warn?: (line: string) => void
}): ResolvedMotionPreset | null {
  const { resolved, diagnostic } = resolveMotionPresetSelection(input)
  if (diagnostic !== null && input.selection !== undefined) {
    reportMotionPresetDiagnostic(input.targetId, input.selection, diagnostic, warn)
  }
  return resolved
}

export function resetReportedMotionPresetDiagnostics(): void {
  reportedDiagnostics.clear()
}
