import { useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerInput } from './native-chat-composer-input'

export function useNativeChatComposerMarkdownPreview({
  scope,
  source,
  enabled,
  isComposing,
  inputRef,
  previewRef
}: {
  scope: string
  source: string
  enabled: boolean
  isComposing: () => boolean
  inputRef: RefObject<NativeChatComposerInput | null>
  previewRef: RefObject<HTMLDivElement | null>
}): {
  active: boolean
  close: () => void
  toggle: (() => void) | undefined
} {
  const [preview, setPreview] = useState<{ scope: string; source: string } | null>(null)
  const available = enabled && source.trim().length > 0
  const active = available && preview?.scope === scope && preview.source === source
  if (preview && !active) {
    setPreview(null)
  }

  const close = useLatestHandler(() => {
    flushSync(() => setPreview(null))
    inputRef.current?.focus()
  })
  const toggle = useLatestHandler(() => {
    if (active) {
      close()
    } else if (available && !isComposing()) {
      flushSync(() => setPreview({ scope, source }))
      previewRef.current?.focus({ preventScroll: true })
    }
  })
  return { active, close, toggle: available ? toggle : undefined }
}
