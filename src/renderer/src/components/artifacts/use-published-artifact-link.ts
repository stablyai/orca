import { useEffect, useRef, useState } from 'react'
import { getPublishedArtifactLink } from './artifact-published-link-client'

type PublishedLinkLookup = {
  key: string
  status: 'loading' | 'loaded' | 'error'
  shareUrl: string | null
}

/** The link already published for a source, looked up while `open`; a null `lookupKey` has none to look up. */
export function usePublishedArtifactLink({
  sourceKey,
  lookupKey,
  open
}: {
  sourceKey: string
  lookupKey: string | null
  open: boolean
}): {
  status: PublishedLinkLookup['status'] | undefined
  shareUrl: string | null
  retry: () => void
  recordPublished: (shareUrl: string) => void
} {
  const [lookupRevision, setLookupRevision] = useState(0)
  const [linkLookup, setLinkLookup] = useState<PublishedLinkLookup | null>(null)
  const lookupSequence = useRef(0)
  // A publish that signed in first records under the account it ended with, not the one it began with.
  const latestLookupKey = useRef(lookupKey)
  const currentLookup = linkLookup?.key === lookupKey ? linkLookup : null

  useEffect(() => {
    const sequence = ++lookupSequence.current
    latestLookupKey.current = lookupKey
    if (!open || !lookupKey) {
      setLinkLookup(null)
      return
    }
    setLinkLookup({ key: lookupKey, status: 'loading', shareUrl: null })
    void getPublishedArtifactLink(sourceKey)
      .then((shareUrl) => {
        if (lookupSequence.current === sequence) {
          setLinkLookup({ key: lookupKey, status: 'loaded', shareUrl })
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to check published artifact link:', error)
        if (lookupSequence.current === sequence) {
          setLinkLookup({ key: lookupKey, status: 'error', shareUrl: null })
        }
      })
    return () => {
      lookupSequence.current += 1
    }
  }, [lookupKey, lookupRevision, open, sourceKey])

  return {
    status: currentLookup?.status,
    shareUrl: currentLookup?.shareUrl ?? null,
    retry: () => setLookupRevision((current) => current + 1),
    recordPublished: (shareUrl) => {
      const key = latestLookupKey.current
      if (key) {
        lookupSequence.current += 1
        setLinkLookup({ key, status: 'loaded', shareUrl })
      }
    }
  }
}
