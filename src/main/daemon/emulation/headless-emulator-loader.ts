import type { HeadlessEmulator } from './headless-emulator'

export type HeadlessEmulatorClass = typeof HeadlessEmulator

let loaded: HeadlessEmulatorClass | null = null
let pending: Promise<HeadlessEmulatorClass> | null = null

/** Keeps @xterm/headless out of desktop boot chunks; loads on the first terminal instead. */
export function loadHeadlessEmulator(): Promise<HeadlessEmulatorClass> {
  if (loaded) {
    return Promise.resolve(loaded)
  }
  pending ??= import('./headless-emulator').then(
    (module) => {
      loaded = module.HeadlessEmulator
      return loaded
    },
    (error: unknown) => {
      // A failed chunk load retries on the next call instead of pinning the rejection.
      pending = null
      throw error
    }
  )
  return pending
}

export function getLoadedHeadlessEmulator(): HeadlessEmulatorClass | null {
  return loaded
}

/** Spawn/attach barrier: a PTY's first byte must find the emulator loaded; a failed load is left to the runtime's deferral. */
export async function preloadHeadlessEmulator(): Promise<void> {
  if (loaded) {
    return
  }
  await loadHeadlessEmulator().catch(() => {})
}
