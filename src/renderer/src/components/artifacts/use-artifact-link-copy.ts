import { useEffect, useState } from 'react'
import { copyArtifactLink } from './artifact-link-actions'

const COPIED_FEEDBACK_MS = 1_500

export function useArtifactLinkCopy(): {
  copied: boolean
  copyLink: (shareUrl: string) => Promise<void>
  markCopied: () => void
} {
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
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
      if (await copyArtifactLink(shareUrl, { showSuccessToast: false })) {
        markCopied()
      }
    },
    markCopied
  }
}
