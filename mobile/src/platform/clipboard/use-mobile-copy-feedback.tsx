import { useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'
import { useAccessibilityAnnouncer } from '../accessibility/accessibility-announcer'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from './clipboard'

export function useMobileCopyFeedback() {
  const clipboard = useClipboardWriter()
  const announce = useAccessibilityAnnouncer()
  const t = useMobileTranslation()
  const writes = useRef({ latest: 0 })
  const [feedback, setFeedback] = useState<{ text: string; id: number } | null>(null)
  const [unspoken, setUnspoken] = useState<number | null>(null)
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
      setFeedback({ text, id: attempt })
      if (!(await announce(copiedLabel)) && attempt === writes.current.latest) {
        setUnspoken(attempt)
      }
    }
  }

  const copyAnnouncement =
    Platform.OS === 'web' ? (
      <View
        aria-live="polite"
        pointerEvents="none"
        style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }}
      >
        {feedback && feedback.id === unspoken ? <Text key={feedback.id}>{copiedLabel}</Text> : null}
      </View>
    ) : null

  return { copyText, copiedText: feedback?.text, copiedLabel, copyAnnouncement }
}
