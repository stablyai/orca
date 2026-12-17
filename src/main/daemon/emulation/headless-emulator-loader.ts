import type { HeadlessEmulator } from './headless-emulator'

export type HeadlessEmulatorClass = typeof HeadlessEmulator

export function createHeadlessEmulatorLoader() {
  let loaded: HeadlessEmulatorClass | null = null
  let pending: Promise<HeadlessEmulatorClass> | null = null

  async function importEmulator(): Promise<HeadlessEmulatorClass> {
    try {
      const { HeadlessEmulator } = await import('./headless-emulator')
      loaded = HeadlessEmulator
      return loaded
    } catch (error) {
      pending = null
      throw error
    }
  }

  function loadHeadlessEmulator(): Promise<HeadlessEmulatorClass> {
    pending ??= importEmulator()
    return pending
  }

  function getLoadedHeadlessEmulator(): HeadlessEmulatorClass | null {
    return loaded
  }

  function isHeadlessEmulatorLoading(): boolean {
    return pending !== null && loaded === null
  }

  /** Let spawn issue I/O before the bundled CommonJS read. Early output joins this same load. */
  async function preloadHeadlessEmulator(): Promise<void> {
    if (!loaded) {
      pending ??= new Promise<void>((resolve) => setImmediate(resolve)).then(importEmulator)
      await pending.catch(() => {})
    }
  }

  return {
    loadHeadlessEmulator,
    getLoadedHeadlessEmulator,
    isHeadlessEmulatorLoading,
    preloadHeadlessEmulator
  }
}

export const {
  loadHeadlessEmulator,
  getLoadedHeadlessEmulator,
  isHeadlessEmulatorLoading,
  preloadHeadlessEmulator
} = createHeadlessEmulatorLoader()
