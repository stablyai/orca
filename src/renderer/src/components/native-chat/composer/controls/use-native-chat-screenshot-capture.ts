import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

type ScreenshotCapture = NonNullable<Window['api']['nativeChat']['captureInteractiveScreenshot']>
type Translate = ReturnType<typeof useTranslate>

async function runNativeChatScreenshotCapture({
  capture,
  attachScreenshot,
  focusComposer,
  isMounted,
  setNotice,
  t
}: {
  capture: ScreenshotCapture
  attachScreenshot: (png: Uint8Array) => void
  focusComposer: () => void
  isMounted: () => boolean
  setNotice: (notice: string | null) => void
  t: Translate
}): Promise<void> {
  try {
    const result = await capture()
    if (!isMounted()) {
      return
    }
    focusComposer()
    if (result.status === 'captured') {
      attachScreenshot(result.png)
    } else if (result.status === 'permission-denied') {
      setNotice(
        t(
          'components.native-chat.composer.screenshotPermissionDenied',
          'Screen Recording permission is off. Allow Orca in System Settings > Privacy & Security > Screen Recording, restart Orca, then try again.'
        )
      )
    } else if (result.status === 'busy') {
      setNotice(
        t(
          'components.native-chat.composer.screenshotBusy',
          'Another screenshot is already being captured.'
        )
      )
    } else if (result.status === 'failed' || result.status === 'unsupported') {
      setNotice(
        t('components.native-chat.composer.screenshotFailed', 'Screenshot failed. Try again.')
      )
    }
    // Cancelled selection has no notice and no attachment.
  } catch {
    if (isMounted()) {
      focusComposer()
      setNotice(
        t('components.native-chat.composer.screenshotFailed', 'Screenshot failed. Try again.')
      )
    }
  }
}

/** Admit successful native screenshots through the composer's existing image-paste intake. */
export function useNativeChatScreenshotCapture({
  capture,
  disabled,
  ownerReady,
  attachScreenshot,
  focusComposer,
  setNotice
}: {
  capture?: ScreenshotCapture
  disabled: boolean
  ownerReady: () => boolean
  attachScreenshot: (png: Uint8Array) => void
  focusComposer: () => void
  setNotice: (notice: string | null) => void
}): { supported: boolean; capturing: boolean; start: () => Promise<void> } {
  const t = useTranslate()
  const [capturing, setCapturing] = useState(false)
  const inFlight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const start = useCallback(async (): Promise<void> => {
    if (!capture || disabled || inFlight.current) {
      return
    }
    if (!ownerReady()) {
      setNotice(
        t(
          'components.native-chat.composer.worktreeNotReady',
          'Worktree not ready — try again in a moment.'
        )
      )
      return
    }
    inFlight.current = true
    setCapturing(true)
    setNotice(null)
    await runNativeChatScreenshotCapture({
      capture,
      attachScreenshot,
      focusComposer,
      isMounted: () => mounted.current,
      setNotice,
      t
    }).finally(() => {
      inFlight.current = false
      if (mounted.current) {
        setCapturing(false)
      }
    })
  }, [attachScreenshot, capture, disabled, focusComposer, ownerReady, setNotice, t])

  return { supported: capture !== undefined, capturing, start }
}
