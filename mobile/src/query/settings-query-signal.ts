import type { HostQuerySignal } from './host-query'

/** The signal of a family that reads only `keys` of the host's settings. */
export function settingsSignal(keys: readonly string[]): HostQuerySignal {
  return {
    events: ['settingsChanged'],
    // An event without a key list (malformed) could name anything.
    matches: (event) =>
      event.type !== 'settingsChanged' ||
      !Array.isArray(event.keys) ||
      event.keys.some((key) => keys.includes(key))
  }
}
