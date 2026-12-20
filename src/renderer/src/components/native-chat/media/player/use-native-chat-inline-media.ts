import { useEffect, useEffectEvent, useState } from 'react'
import { getLocalImageCacheKey } from '@/components/editor/document-images/useLocalImageSrc'
import type { NativeChatImageRuntimeContext } from '../images/native-chat-image-runtime-context'
import {
  readNativeChatInlineMedia,
  type NativeChatInlineMediaRead
} from './native-chat-inline-media-read'

/** Null while the file is unread. Keyed by the file, so a rebuilt context never restarts playback. */
export function useNativeChatInlineMedia(
  filePath: string | undefined,
  context: NativeChatImageRuntimeContext,
  active: boolean
): { media: NativeChatInlineMediaRead | null; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const identity =
    active && filePath && context
      ? [getLocalImageCacheKey(filePath, context.connectionId, context), attempt].join('\0')
      : ''
  const [settled, setSettled] = useState<{ identity: string; media: NativeChatInlineMediaRead }>()
  const read = useEffectEvent(() =>
    filePath && context ? readNativeChatInlineMedia(context, filePath) : null
  )
  useEffect(() => {
    if (!identity) {
      return
    }
    let live = true
    void read()?.then((media) => {
      if (live) {
        setSettled({ identity, media })
      }
    })
    return () => {
      live = false
    }
  }, [identity])
  return {
    media: identity && settled?.identity === identity ? settled.media : null,
    retry: () => setAttempt((value) => value + 1)
  }
}
