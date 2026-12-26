import { requireOptionalNativeModule } from 'expo-modules-core'

export type OrcaUsageWidgetModule = {
  /** Stores the widget payload JSON and redraws every placed usage widget. */
  updateSummary(json: string): void
  /** Forgets the stored payload; placed widgets fall back to their open-the-app state. */
  clearSummary(): void
  /** Whether a usage widget is on the home screen. */
  hasPlacedWidgets(): boolean
}

/** Null off Android and in a binary built before the module existed. */
export const OrcaUsageWidget = requireOptionalNativeModule<OrcaUsageWidgetModule>('OrcaUsageWidget')
