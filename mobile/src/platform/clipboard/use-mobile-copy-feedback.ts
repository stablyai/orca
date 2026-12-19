import { useEffect, useRef, useState } from 'react'
import { AccessibilityInfo } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from './clipboard'

export function useMobileCopyFeedback() {
  const clipboard = useClipboardWriter()
  const t = useMobileTranslation()
  const writes = useRef({ latest: 0 })
  const [feedback, setFeedback] = useState<{ text: string } | null>(null)
  const copiedLabel = t('common.copied', 'Copied')

  useEffect(() => {
    const scope = writes.current
    return () => {
      scope.latest++
    }
  }, [])

  useEffect(() => {
    if (!feedback) {
      return
    }
    const timer = setTimeout(() => setFeedback(null), 1500)
    return () => clearTimeout(timer)
  }, [feedback])

  const copyText = async (text: string, onFailure: () => void) => {
    const attempt = ++writes.current.latest
    try {
      await clipboard.writeText(text)
    } catch {
      if (attempt === writes.current.latest) {
        setFeedback(null)
        onFailure()
      }
      return
    }
    if (attempt === writes.current.latest) {
      setFeedback({ text })
      AccessibilityInfo.announceForAccessibility(copiedLabel)
    }
  }

  return { copyText, copiedText: feedback?.text, copiedLabel }
}
