import { readFile, unlink } from 'node:fs/promises'
import { getLegacyViewerPath } from './linear-credential-paths'
import type { LinearViewer } from '#shared/linear/workspace-types'

// The one read from disk, which every caller shares; null before it is asked for.
let legacyViewer: Promise<LinearViewer | null> | null = null

async function readLegacyViewerFromDisk(): Promise<LinearViewer | null> {
  try {
    const raw = await readFile(getLegacyViewerPath(), { encoding: 'utf-8' })
    const parsed = JSON.parse(raw) as Partial<LinearViewer>
    if (typeof parsed?.displayName !== 'string' || typeof parsed?.organizationName !== 'string') {
      return null
    }
    return {
      displayName: parsed.displayName,
      email: typeof parsed.email === 'string' ? parsed.email : null,
      organizationId: typeof parsed.organizationId === 'string' ? parsed.organizationId : undefined,
      organizationName: parsed.organizationName,
      organizationUrlKey:
        typeof parsed.organizationUrlKey === 'string' ? parsed.organizationUrlKey : undefined
    }
  } catch {
    return null
  }
}

export function getLegacyViewer(): Promise<LinearViewer | null> {
  legacyViewer ??= readLegacyViewerFromDisk()
  return legacyViewer
}

export async function clearLegacyViewerOnDisk(): Promise<void> {
  try {
    await unlink(getLegacyViewerPath())
  } catch {
    // Legacy viewer cleanup is best-effort when storage is absent or unavailable.
  }
}

// Keep the empty cache loaded so removal does not trigger another disk read.
export function forgetLegacyViewer(): void {
  legacyViewer = Promise.resolve(null)
}

export function resetLegacyViewerCache(): void {
  legacyViewer = null
}
