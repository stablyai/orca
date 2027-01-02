import { useCallback, useEffect, useState, type RefObject } from 'react'
import { copyArtifactLink } from './artifact-link-actions'

const COPIED_FEEDBACK_MS = 1_500

export function useArtifactLinkCopy(shareVisit: RefObject<number>): {
  copied: boolean
  copyLink: (shareUrl: string) => Promise<void>
  markCopied: () => void
  resetCopied: () => void
} {
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  const resetCopied = useCallback(() => setCopiedAt(null), [])
  const markCopied = (): void => setCopiedAt(performance.now())

  useEffect(() => {
    if (copiedAt === null) {
      return
    }
    const timer = window.setTimeout(() => setCopiedAt(null), COPIED_FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [copiedAt])

  return {
    copied: copiedAt !== null,
    copyLink: async (shareUrl) => {
      const visit = shareVisit.current
      const copied = await copyArtifactLink(shareUrl, { showSuccessToast: false })
      if (copied && shareVisit.current === visit) {
        markCopied()
      }
    },
    markCopied,
    resetCopied
  }
}
