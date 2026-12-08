import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  nativeChatAppearanceStyle,
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS
} from '../../appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '../../appearance/use-native-chat-store-appearance-style'
import { readNativeChatVisualTheme } from './use-native-chat-visual-theme'

let published: string | null = null
let probe: HTMLDivElement | null = null
let probeStyle: string | null = null

function prepareThemeProbe(): HTMLDivElement {
  if (!probe) {
    probe = document.createElement('div')
    probe.hidden = true
    probe.className = NATIVE_CHAT_APPEARANCE_ROOT_CLASS
    document.body.appendChild(probe)
  }
  const style = nativeChatAppearanceStyle(useAppStore.getState().settings)
  const snapshot = JSON.stringify(style)
  if (snapshot === probeStyle) {
    return probe
  }
  probeStyle = snapshot
  probe.removeAttribute('style')
  for (const [name, value] of Object.entries(style)) {
    if (name.startsWith('--')) {
      probe.style.setProperty(name, String(value))
    }
  }
  if (style.color) {
    probe.style.color = style.color
  }
  if (style.colorScheme) {
    probe.style.colorScheme = style.colorScheme
    probe.dataset.nativeChatScheme = style.colorScheme
  } else {
    delete probe.dataset.nativeChatScheme
  }
  return probe
}

/** Resolve the same chat scope even when Open or session restore has no mounted transcript. */
export function publishNativeChatVisualGuestTheme(): void {
  const publish = window.api?.nativeChat?.publishVisualGuestTheme
  if (!publish) {
    return
  }
  const theme = readNativeChatVisualTheme(prepareThemeProbe())
  const snapshot = JSON.stringify(theme)
  if (snapshot !== published) {
    publish(theme)
    published = snapshot
  }
}

/** One subscriber outlives file panes; theme updates never reload their documents. */
export function NativeChatVisualGuestThemePublisher(): null {
  const style = useNativeChatStoreAppearanceStyle()
  useEffect(() => {
    let frame: number | null = null
    let afterFrame: number | null = null
    const schedule = (): void => {
      if (
        frame !== null ||
        afterFrame !== null ||
        !window.api?.nativeChat?.publishVisualGuestTheme
      ) {
        return
      }
      frame = requestAnimationFrame(() => {
        frame = null
        prepareThemeProbe()
        afterFrame = window.setTimeout(() => {
          afterFrame = null
          publishNativeChatVisualGuestTheme()
        }, 0)
      })
    }
    schedule()
    const observer = new MutationObserver(schedule)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style']
    })
    return () => {
      observer.disconnect()
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
      if (afterFrame !== null) {
        clearTimeout(afterFrame)
      }
    }
  }, [style])
  return null
}
