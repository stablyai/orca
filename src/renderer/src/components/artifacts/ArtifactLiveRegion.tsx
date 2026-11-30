import { useLayoutEffect, useRef } from 'react'

/** A polite live region that reads `message` once per `seq` change.
 *
 * Why the region's DOM text, not React children: a live region re-reads only when its text changes, so
 * a repeated message gets a trailing no-break space when it matches the text last committed to this
 * region. Comparing against the committed text (not a counter's parity) keeps any number of updates
 * that land in one commit from cancelling out into unchanged text. */
export function ArtifactLiveRegion({
  message,
  seq
}: {
  message: string
  seq: number
}): React.JSX.Element {
  const regionRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const region = regionRef.current
    if (!region) {
      return
    }
    region.textContent = message !== '' && message === region.textContent ? `${message} ` : message
  }, [message, seq])
  return <span ref={regionRef} className="sr-only" aria-live="polite" />
}
