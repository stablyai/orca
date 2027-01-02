import {
  getLoadedWindowsSecurity,
  loadWindowsSecurity
} from '../../../shared/secure-storage/windows-security-addon'

/** libuv spawns with bInheritHandles=TRUE, so an inheritable std handle reaches every child, and a
 * long-lived one (the WSL holder, the daemon) keeps a launcher's pipe open after Orca exits. */
export function clearWindowsStdHandleInheritance(
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  try {
    const security = loadWindowsSecurity()
    if ('error' in security) {
      console.warn(`[startup] std handles stay inheritable; addon unavailable: ${security.error}`)
      return
    }
    for (const failure of security.addon.clearStdHandleInheritance()) {
      console.warn(`[startup] ${failure.stream} stays inheritable; Win32 error ${failure.code}`)
    }
  } catch (error) {
    console.warn('[startup] std handles stay inheritable:', error)
  }
}

function resolveDetachedStdHandlesRunner(): (<T>(fn: () => T) => T) | null {
  try {
    const security = getLoadedWindowsSecurity()
    if (!security || 'error' in security) {
      return null
    }
    if (!security.addon.hasNativeExport('withDetachedStdHandles')) {
      console.warn('[startup] std handles stay attached around Crashpad; the addon build is stale')
      return null
    }
    return security.addon.withDetachedStdHandles
  } catch (error) {
    console.warn('[startup] std handles stay attached around Crashpad:', error)
    return null
  }
}

/** Detaches redirected (pipe/disk) std handles only while `fn` runs so Crashpad skips them instead
 * of failing CreateProcess with 0x57 on non-inheritable handles or inheriting launcher pipes. Uses
 * the addon already loaded at top-level startup by `clearWindowsStdHandleInheritance()`. */
export function withDetachedWindowsStdHandles<T>(
  fn: () => T,
  platform: NodeJS.Platform = process.platform
): T {
  if (platform !== 'win32') {
    return fn()
  }
  const runWithDetached = resolveDetachedStdHandlesRunner()
  return runWithDetached ? runWithDetached(fn) : fn()
}
