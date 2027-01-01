import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  normalizePerforceSettings,
  type PerforceSettings
} from '../../../../../shared/perforce/perforce-settings'

/** The user's Settings > Perforce values with defaults filled in. */
export function usePerforceSettings(): PerforceSettings {
  const raw = useAppStoreKey('settings', (settings) => settings?.perforce)
  return useMemo(() => normalizePerforceSettings(raw), [raw])
}
