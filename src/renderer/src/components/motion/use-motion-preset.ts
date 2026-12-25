import { useEffect, useMemo } from 'react'
import type { MotionTargetId } from '../../../../shared/motion/motion-presets'
import { usePluginMotionPresets } from '@/store/plugins/appearance/plugin-motion-presets'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  reportMotionPresetDiagnostic,
  resolveMotionPresetSelection,
  type ResolvedMotionPreset
} from './motion-preset-registry'

/** The target's explicitly selected plugin preset, or null for the official Orca behavior. */
export function useMotionPresetForTarget(targetId: MotionTargetId): ResolvedMotionPreset | null {
  const registrations = usePluginMotionPresets()
  const selection = useAppStoreKey(
    'settings',
    (settings) => settings?.motionPresetByTarget?.[targetId]
  )
  const resolution = useMemo(
    () => resolveMotionPresetSelection({ targetId, selection, registrations }),
    [registrations, selection, targetId]
  )
  useEffect(() => {
    if (resolution.diagnostic !== null && selection !== undefined) {
      reportMotionPresetDiagnostic(targetId, selection, resolution.diagnostic)
    }
  }, [resolution.diagnostic, selection, targetId])
  return resolution.resolved
}
