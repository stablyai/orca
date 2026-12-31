import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'

function createProbeEventName(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    let hex = ''
    for (const byte of bytes) {
      hex += byte.toString(16).padStart(2, '0')
    }
    return `orca-ep-${hex}`
  }
  return `orca-ep-${Math.random().toString(36).slice(2)}-${Date.now()}`
}

/** Private preload state: page code cannot report itself clean or read the challenge. */
export function installBrowserGuestEditProtection(port: {
  send: (channel: string, payload: unknown) => void
  on: (channel: string, listener: (payload: unknown) => void) => void
  onPageHide?: () => void
  /** document.open() removed every window listener, along with the fields the user was in. */
  onListenersLost?: () => void
}): void {
  let dirty = false
  let generation: string | null = null
  let lastReported: string | undefined
  let pictureInPictureTimer: ReturnType<typeof setTimeout> | undefined
  let probeAlive = false
  const probeEvent = createProbeEventName()

  const onProbe = (): void => {
    probeAlive = true
  }
  const edited = (): void => {
    dirty = true
    report()
  }
  const pictureInPictureChanged = (): void => report()
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!event.isTrusted) {
      return
    }
    // Initial child readiness was sent at install. Restored documents need a fresh challenge.
    if (!event.persisted && window !== window.top) {
      report()
      return
    }
    port.send(BROWSER_GUEST_PROTECTION_REPORT, { ready: true })
  }
  const onPageHide = (event: PageTransitionEvent): void => {
    if (event.isTrusted) {
      clearTimeout(pictureInPictureTimer)
      pictureInPictureTimer = undefined
    }
    port.onPageHide?.()
  }

  const attachWindowListeners = (): void => {
    // Capture before page handlers; reset, submit and SPA steps do not retire the document's edits.
    window.addEventListener(probeEvent, onProbe, true)
    window.addEventListener('input', edited, true)
    window.addEventListener('change', edited, true)
    // Video picture-in-picture events bubble from the element; a document picture-in-picture
    // window reports its own close.
    window.addEventListener('enterpictureinpicture', pictureInPictureChanged, true)
    window.addEventListener('leavepictureinpicture', pictureInPictureChanged, true)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('pagehide', onPageHide)
  }

  // document.open()/write() clears all window/document event listeners without reloading the preload.
  // Detect stripped listeners via a private capture probe, latch dirty, and reinstall observers.
  const verifyListenersAttached = (): boolean => {
    probeAlive = false
    try {
      window.dispatchEvent(new Event(probeEvent))
    } catch {
      probeAlive = false
    }
    if (probeAlive) {
      return false
    }
    dirty = true
    attachWindowListeners()
    port.onListenersLost?.()
    return true
  }

  const report = (snapshot = false): void => {
    verifyListenersAttached()
    if (!generation) {
      return
    }
    const payload = {
      generation,
      dirty,
      pictureInPicture: isPictureInPicture(),
      contentType: document.contentType
    }
    // A shadow root can hide the exit event. Poll only while this frame reports PiP.
    if (payload.pictureInPicture && pictureInPictureTimer === undefined) {
      pictureInPictureTimer = setTimeout(() => {
        pictureInPictureTimer = undefined
        report()
      }, 1_000)
    } else if (!payload.pictureInPicture) {
      clearTimeout(pictureInPictureTimer)
      pictureInPictureTimer = undefined
    }
    const key = `${dirty} ${payload.pictureInPicture} ${payload.contentType}`
    if (snapshot || key !== lastReported) {
      lastReported = key
      port.send(BROWSER_GUEST_PROTECTION_REPORT, payload)
    }
  }

  attachWindowListeners()
  // MutationObserver survives document.open() and fires immediately when document.open()/write() replaces documentElement.
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => {
      if (verifyListenersAttached()) {
        report()
      }
    })
    observer.observe(document, { childList: true })
  }
  const documentPictureInPicture =
    'documentPictureInPicture' in window ? window.documentPictureInPicture : undefined
  if (documentPictureInPicture instanceof EventTarget) {
    documentPictureInPicture.addEventListener('enter', () => {
      report()
      const pictureInPictureWindow =
        'window' in documentPictureInPicture ? documentPictureInPicture.window : undefined
      if (pictureInPictureWindow instanceof EventTarget) {
        pictureInPictureWindow.addEventListener('pagehide', pictureInPictureChanged)
      }
    })
  }
  port.on(BROWSER_GUEST_PROTECTION_CHALLENGE, (payload) => {
    if (typeof payload !== 'string') {
      return
    }
    generation = payload
    report(true)
  })
  port.send(BROWSER_GUEST_PROTECTION_REPORT, { ready: true })
}

function isPictureInPicture(): boolean {
  if (document.pictureInPictureElement) {
    return true
  }
  const documentPictureInPicture =
    'documentPictureInPicture' in window ? window.documentPictureInPicture : undefined
  return Boolean(
    documentPictureInPicture &&
    typeof documentPictureInPicture === 'object' &&
    'window' in documentPictureInPicture &&
    documentPictureInPicture.window
  )
}
