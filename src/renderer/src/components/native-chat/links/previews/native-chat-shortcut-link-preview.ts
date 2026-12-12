import type { ShortcutStoryPreviewResult } from '../../../../../../shared/shortcut/shortcut-story-preview'
import type { ShortcutStoryReference } from '../../../../../../shared/shortcut/shortcut-story-reference'
import { onShortcutTokenChange } from '@/lib/shortcut/shortcut-connection-store'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'

const previews = createHoverPreviewCache<ShortcutStoryPreviewResult>({
  freshMs: 60_000,
  maxEntries: 200
})

// A different token can see different stories, so nothing cached under the old one may paint.
onShortcutTokenChange(() => previews.clear())

export function shortcutPreviewKey(reference: ShortcutStoryReference): string {
  return `${reference.workspaceSlug ?? '*'}:${reference.storyId}`
}

export function readCachedShortcutPreview(
  reference: ShortcutStoryReference
): ShortcutStoryPreviewResult | null {
  return previews.read(shortcutPreviewKey(reference))
}

export function loadShortcutPreview(
  reference: ShortcutStoryReference
): Promise<ShortcutStoryPreviewResult> {
  const key = shortcutPreviewKey(reference)
  return previews
    .load(key, async () => {
      const result = await window.api.shortcut.getStoryPreview(reference)
      // Only a story is worth keeping: connecting or fixing a token must show on the next open.
      if (result.kind !== 'story') {
        previews.expire(key)
      }
      return result
    })
    .then((result) => result ?? { kind: 'failed' })
}
