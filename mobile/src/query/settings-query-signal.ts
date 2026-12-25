import { createContext } from 'react'
import type { GlobalSettings } from '../../../src/shared/settings/global-settings-types'
import type { HostQuerySignal } from './host-query'

export const HostSettingsChangeEventsContext = createContext(false)

/** `experimentalAccountSwitching` is retired, but older hosts still publish it. */
type HostSettingKey = keyof GlobalSettings | 'experimentalAccountSwitching'

/** The signal of a family that reads only `keys` of the host's settings. */
export function settingsSignal(keys: readonly HostSettingKey[]): HostQuerySignal {
  return {
    events: ['settingsChanged'],
    // An event without a key list (malformed) could name anything.
    matches: (event) =>
      event.type !== 'settingsChanged' ||
      !Array.isArray(event.keys) ||
      keys.some((key) => event.keys.includes(key))
  }
}
