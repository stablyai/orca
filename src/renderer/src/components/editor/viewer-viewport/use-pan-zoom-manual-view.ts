import { useEffect, useState } from 'react'
import {
  imagePanZoomCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import type { PanZoomSize, PanZoomView } from '../../../../../shared/document-preview/pan-zoom-view'

function recallCachedManualView(
  cacheKey: string | null | undefined,
  size: PanZoomSize | null
): PanZoomView | null {
  if (!cacheKey || !size) {
    return null
  }
  const cached = imagePanZoomCache.get(cacheKey)
  return cached && cached.content.width === size.width && cached.content.height === size.height
    ? cached.view
    : null
}

/** Keeps manual pan/zoom view state synced with per-pane cache across parking remounts. */
export function usePanZoomManualView(
  content: PanZoomSize | null,
  cacheKey?: string | null,
  cacheOwnerId?: string
): [PanZoomView | null, React.Dispatch<React.SetStateAction<PanZoomView | null>>] {
  const [manualView, setManualView] = useState<PanZoomView | null>(() =>
    recallCachedManualView(cacheKey, content)
  )
  const [viewContent, setViewContent] = useState(content)
  const [trackedCacheKey, setTrackedCacheKey] = useState(cacheKey)
  if (
    trackedCacheKey !== cacheKey ||
    viewContent?.width !== content?.width ||
    viewContent?.height !== content?.height ||
    (viewContent === null) !== (content === null)
  ) {
    setTrackedCacheKey(cacheKey)
    setViewContent(content)
    setManualView(recallCachedManualView(cacheKey, content))
  }

  useEffect(() => {
    if (!cacheKey || !content) {
      return
    }
    if (manualView) {
      setWithLRU(
        imagePanZoomCache,
        cacheKey,
        { content, view: manualView },
        undefined,
        cacheOwnerId
      )
    } else {
      imagePanZoomCache.delete(cacheKey)
    }
  }, [cacheKey, cacheOwnerId, content, manualView])

  return [manualView, setManualView]
}
