import type * as HeadlessEmulators from './headless-emulator-entry'

type Emulators = typeof HeadlessEmulators

let loaded: Emulators | undefined
let pending: Promise<Emulators> | undefined

export function loadHeadlessEmulator(): Promise<Emulators> {
  pending ??= import('./headless-emulator-entry').then(
    (emulators) => {
      loaded = emulators
      return emulators
    },
    (error: unknown) => {
      pending = undefined
      throw error
    }
  )
  return pending
}

export function isHeadlessEmulatorLoaded(): boolean {
  return loaded !== undefined
}

export function getLoadedHeadlessEmulator(): Emulators['HeadlessEmulator'] {
  if (!loaded) {
    throw new Error('Load the headless emulator before attaching a PTY or delivering its output')
  }
  return loaded.HeadlessEmulator
}
