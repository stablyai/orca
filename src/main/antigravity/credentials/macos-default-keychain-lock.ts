import { performance } from 'node:perf_hooks'
import { readMacOSKeychainLock } from './native-macos-credentials'

const REUSE_MS = 5_000
let probe: { startedAt: number; locked: Promise<boolean> } | null = null
let lastLocked = true

/** Whether macOS's default keychain is locked, read without a dialog. Checks close together share
 *  one probe; an unanswered probe keeps the last answer, `locked` at first. */
export function isDefaultMacOSKeychainLocked(): Promise<boolean> {
  const now = performance.now()
  if (!probe || now - probe.startedAt >= REUSE_MS) {
    const locked = readMacOSKeychainLock().then((lock) => {
      lastLocked = lock === 'timeout' ? lastLocked : lock === 'locked'
      return lastLocked
    })
    probe = { startedAt: now, locked }
  }
  return probe.locked
}
