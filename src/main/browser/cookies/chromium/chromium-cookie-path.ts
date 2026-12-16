import { statSync } from 'node:fs'
import { join } from 'node:path'

// Chromium 96+ uses Network/Cookies; older profiles keep Cookies at the profile root.
export function resolveChromiumCookiesPath(profileDir: string): string | null {
  for (const path of [join(profileDir, 'Network', 'Cookies'), join(profileDir, 'Cookies')]) {
    try {
      statSync(path)
      return path
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
  }
  return null
}
