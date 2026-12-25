import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { followBotPermissionDefault } from './bot-home-permission-sync'
import { followLookAroundDefault } from './bot-look-around-default'

/** Bots follow the host defaults they don't override, as those defaults change. */
export function followBotSettings(
  runtime: OrcaRuntimeService,
  onSettingsChanged: RuntimeStore['onSettingsChanged']
): void {
  followBotPermissionDefault(runtime, onSettingsChanged)
  followLookAroundDefault(runtime, onSettingsChanged)
}
