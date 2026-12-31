import type { MobileFilePreviewResult } from './mobile-file-preview-response'

const KEPT_MS = 10 * 60_000
const KEPT_FILES = 20
const KEPT_CHARS = 4_000_000

type KeptPreview = { preview: MobileFilePreviewResult; readAt: number }

const kept = new Map<string, KeptPreview>()

function chars(preview: MobileFilePreviewResult): number {
  if (preview.status !== 'ready') {
    return 0
  }
  return 'content' in preview
    ? preview.content.length
    : preview.kind === 'image'
      ? preview.dataUri.length
      : 0
}

/** A file as last read, to draw while it is read again. `key` names its computer, server and path. */
export function readKeptFilePreview(key: string): KeptPreview | null {
  const entry = kept.get(key)
  return entry && Date.now() - entry.readAt < KEPT_MS ? entry : null
}

/** Keeps the file a read brought; an answer that it cannot be shown drops the older one. */
export function keepFilePreview(key: string, preview: MobileFilePreviewResult): void {
  if (preview.status === 'loading' || preview.status === 'waiting') {
    return
  }
  kept.delete(key)
  if (preview.status !== 'error') {
    kept.set(key, { preview, readAt: Date.now() })
  }
  let total = 0
  for (const entry of kept.values()) {
    total += chars(entry.preview)
  }
  for (const [oldest, entry] of kept) {
    if (kept.size <= KEPT_FILES && total <= KEPT_CHARS) {
      return
    }
    kept.delete(oldest)
    total -= chars(entry.preview)
  }
}
