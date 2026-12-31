import { useState } from 'react'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  publishArtifactFromSurface,
  unpublishArtifactFromSurface,
  type ArtifactRequestSource,
  type PreparedArtifactRequest
} from './artifact-publish-flow'
import { usePublishedArtifactLink } from './use-published-artifact-link'

// Outside the hook: React Compiler skips a function holding try/finally.
async function whilePending<T>(
  setPending: (pending: boolean) => void,
  work: () => Promise<T>
): Promise<T> {
  setPending(true)
  try {
    return await work()
  } finally {
    setPending(false)
  }
}

/** One source's sharing as its surface shows it: whether it may publish, its live link, and the writes. */
export function useArtifactPublishing({
  sourceKey,
  createRequest,
  open,
  disabled
}: {
  sourceKey: string
  createRequest: ArtifactRequestSource
  open: boolean
  disabled?: boolean
}) {
  const [publishing, setPublishing] = useState(false)
  const [unpublishing, setUnpublishing] = useState(false)
  // A read whose notice the sharer has to see before it goes out.
  const [heldFor, setHeldFor] = useState<{
    sourceKey: string
    prepared: PreparedArtifactRequest
  } | null>(null)
  // Only for the source it was read from: a surface that moved on to another file drops it.
  const held = heldFor?.sourceKey === sourceKey && open ? heldFor.prepared : null
  const setHeld = (prepared: PreparedArtifactRequest | null): void =>
    setHeldFor(prepared ? { sourceKey, prepared } : null)
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const settings = useAppStoreKey('settings')
  const signedIn = authStatus?.state === 'connected'
  const teamBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  const sharingEnabled = !teamBlocked && settings?.artifactSharingEnabled === true
  const accountKey =
    authStatus?.state === 'connected'
      ? JSON.stringify([
          authStatus.activeProfileId,
          authStatus.cloud?.userId ?? null,
          authStatus.cloud?.cloudProfileId ?? null,
          authStatus.cloud?.activeOrgId ?? null
        ])
      : null
  const lookupKey = accountKey ? JSON.stringify([accountKey, sourceKey]) : null
  const busy = publishing || unpublishing
  const blocked = disabled || busy

  const lookup = usePublishedArtifactLink({ sourceKey, lookupKey, open })

  const publish = async (): Promise<void> => {
    if (blocked || !signedIn || !sharingEnabled) {
      return
    }
    await whilePending(setPublishing, async () => {
      const confirmed = held
      setHeld(null)
      const result = confirmed
        ? await publishArtifactFromSurface(async () => confirmed.request)
        : await publishArtifactFromSurface(createRequest, setHeld)
      if (result) {
        lookup.recordPublished(result.item.shareUrl)
      }
    })
  }

  /** Takes the link down; false when it may still work. */
  const unpublish = async (): Promise<boolean> => {
    if (busy) {
      return false
    }
    return whilePending(setUnpublishing, async () => {
      const stopped = await unpublishArtifactFromSurface(sourceKey)
      if (stopped) {
        lookup.recordPublished(null)
      }
      return stopped
    })
  }

  return {
    authStatus,
    signedIn,
    teamBlocked,
    sharingEnabled,
    publishing,
    unpublishing,
    busy,
    blocked,
    held,
    clearHeld: () => setHeld(null),
    publishedLink: lookup.shareUrl,
    checkingLink: signedIn && lookup.status !== 'loaded' && lookup.status !== 'error',
    checkFailed: lookup.status === 'error',
    retryCheck: lookup.retry,
    publish,
    unpublish
  }
}

export type ArtifactPublishing = ReturnType<typeof useArtifactPublishing>
