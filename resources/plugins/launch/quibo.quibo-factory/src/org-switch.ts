import { plugin } from 'orca'

const POLL_MS = 500

/** Call from `setup`; `forget` drops everything on screen that belongs to the previous org. */
export function watchOrganisation(forget: () => unknown): void {
  let seen: string | null = null
  async function check(): Promise<void> {
    // A silent worker changes nothing; the panel's own requests report it.
    const next = await plugin.request('organisation', null).catch(() => seen)
    const switched = seen !== null && next !== seen
    seen = next
    if (switched) {
      await forget()
    }
  }
  void check()
  setInterval(() => void check(), POLL_MS)
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    organisation: { input: null; output: string }
  }
}
