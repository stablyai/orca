import { useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'
import { useAccessibilityAnnouncer } from '../accessibility/accessibility-announcer'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from './clipboard'

export function useMobileCopyFeedback() {
  const clipboard = useClipboardWriter()
  const result = useMobileCopyResult()
  const copyText = (text: string, onFailure: () => void) =>
    result.runCopy(text, () => clipboard.writeText(text), onFailure)
  return {
    copyText,
    copiedText: result.copiedKey,
    copiedLabel: result.copiedLabel,
    copyAnnouncement: result.copyAnnouncement
  }
}

// Host-managed copies identify the control without retaining its secret in feedback state.
export function useMobileCopyResult(announcement?: string) {
  const announce = useAccessibilityAnnouncer()
  const t = useMobileTranslation()
  const writes = useRef({ latest: 0 })
  const [feedback, setFeedback] = useState<{ key: string; id: number } | null>(null)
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

  const runCopy = async (
    key: string,
    write: () => Promise<boolean | void>,
    onFailure?: () => void
  ) => {
    const attempt = ++writes.current.latest
    let copied: boolean
    try {
      copied = (await write()) !== false
    } catch {
      if (attempt === writes.current.latest) {
        setFeedback(null)
        onFailure?.()
      }
      return
    }
    if (attempt === writes.current.latest) {
      if (!copied) {
        setFeedback(null)
        return
      }
      setFeedback({ key, id: attempt })
      if (!(await announce(announcement ?? copiedLabel)) && attempt === writes.current.latest) {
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
        {feedback && feedback.id === unspoken ? (
          <Text key={feedback.id}>{announcement ?? copiedLabel}</Text>
        ) : null}
      </View>
    ) : null

  return { runCopy, copiedKey: feedback?.key, copiedLabel, copyAnnouncement }
}
