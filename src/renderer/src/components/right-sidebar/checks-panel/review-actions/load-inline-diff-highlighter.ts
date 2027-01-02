import { getFiletypeFromFileName, preloadHighlighter } from '@pierre/diffs'
import { NATIVE_CHAT_DIFF_RENDER_OPTIONS } from '@/components/native-chat/tools/diffs/native-chat-diff-worker-pool'
import { ensurePierreHighlightsLoaded } from '@/lib/syntax-highlighting/pierre-highlights-loader'

/** Answers whether this file's own language can be drawn. A failed load is not kept, so asking again tries again. */
export function loadInlineDiffHighlighter(path: string): Promise<boolean> {
  const { theme, preferredHighlighter } = NATIVE_CHAT_DIFF_RENDER_OPTIONS
  const langs = [getFiletypeFromFileName(path)]
  return ensurePierreHighlightsLoaded()
    .then(() => preloadHighlighter({ themes: Object.values(theme), langs, preferredHighlighter }))
    .then(
      () => true,
      () => false
    )
}
