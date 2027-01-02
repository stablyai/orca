import { useEffect, useRef } from 'react'

type ClipboardReadOnReturn = {
  /** A page to copy from is opening; `opening` tells whether it did. */
  expectCopy: (opening: Promise<boolean>) => void
  /** Drops a read still pending, but still reads on the next return if a copy is expected. */
  dropPendingRead: () => void
  /** Drops a read still pending and expects no copy anymore. */
  stopExpecting: () => void
}

/** Hands `onText` what was copied in the browser, once the user is back in this window. */
export function useClipboardReadOnReturn(onText: (text: string) => void): ClipboardReadOnReturn {
  const awaitingCopy = useRef<Promise<boolean> | null>(null)
  // A read whose number is no longer the latest is dropped.
  const reads = useRef(0)

  useEffect(
    () => () => {
      reads.current++
    },
    []
  )
  useEffect(() => {
    const onFocus = (): void => {
      const opening = awaitingCopy.current
      if (!opening) {
        return
      }
      // One read per opening of the page, whatever it finds.
      awaitingCopy.current = null
      const read = ++reads.current
      void opening
        .then((opened) =>
          opened && read === reads.current ? window.api.ui.readClipboardText() : null
        )
        .then((text) => {
          if (text !== null && read === reads.current) {
            onText(text)
          }
        })
        .catch(() => {})
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  })

  return {
    expectCopy: (opening) => {
      reads.current++
      awaitingCopy.current = opening
    },
    dropPendingRead: () => {
      reads.current++
    },
    stopExpecting: () => {
      reads.current++
      awaitingCopy.current = null
    }
  }
}
