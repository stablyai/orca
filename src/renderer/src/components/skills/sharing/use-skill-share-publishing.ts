import { useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SkillSharePreview,
  SkillShareProgress
} from '#shared/skills/sharing/skill-sharing-contract'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import { derivedBundleName } from '@/components/skills/sharing/skill-bundle-name'
import {
  blockedByTeamError,
  nameTakenError,
  operationError
} from '@/components/skills/sharing/skill-share-error-text'
import { lookUpSkillShareInstall } from '@/components/skills/sharing/skill-share-package-selection'

/** Prepares a copy of the skills while the dialog is open, then publishes it, cancels the upload or throws the copy away. */
export function useSkillSharePublishing({
  selectedSkills,
  open,
  onOpenChange
}: {
  selectedSkills: DiscoveredSkill[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslate()
  const [preview, setPreview] = useState<SkillSharePreview | null>(null)
  // Publishing requires a Cloud account; this dialog needs presence, not publisher identity.
  const [hasCloudAccount, setHasCloudAccount] = useState(false)
  const [releaseNotes, setReleaseNotes] = useState('')
  const [progress, setProgress] = useState<SkillShareProgress | null>(null)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [publishingNewVersion, setPublishingNewVersion] = useState(false)
  const generation = useRef(0)
  const publishingRef = useRef(false)
  const cancellationRequested = useRef(false)
  /** Raised to prepare again while the dialog stays open. */
  const [preparation, setPreparation] = useState(0)
  const installUndecided = useRef(false)
  const keepReleaseNotes = useRef(false)

  useEffect(() => {
    if (!open || selectedSkills.length === 0) {
      return
    }
    const current = ++generation.current
    let disposed = false
    let retainedPreparationId: string | null = null
    setPreview(null)
    if (!keepReleaseNotes.current) {
      setReleaseNotes('')
    }
    keepReleaseNotes.current = false
    setShareUrl(null)
    setProgress(null)
    setError(null)
    setPublishingNewVersion(false)
    setPreparing(true)
    const bundleName = derivedBundleName(selectedSkills)
    void (async () => {
      const { install: managedInstall, undecided } = await lookUpSkillShareInstall(selectedSkills)
      if (disposed) {
        return null
      }
      installUndecided.current = undecided
      const nextPreview = await window.api.skills.prepareShare({
        skillIds: selectedSkills.map((skill) => skill.id),
        // Only these folders' roots may start a stopped WSL distro.
        skillDirectories: selectedSkills.map((skill) => skill.directoryPath),
        bundleName,
        ...(managedInstall ? { packageId: managedInstall.packageId } : {})
      })
      retainedPreparationId = nextPreview.preparationId
      const auth = await window.api.orcaProfiles.authStatus()
      return { nextPreview, auth, managedInstall }
    })()
      .then(async (prepared) => {
        if (!prepared) {
          return
        }
        const { nextPreview, auth, managedInstall } = prepared
        if (disposed || generation.current !== current) {
          await window.api.skills.releaseShare(nextPreview.preparationId)
          return
        }
        retainedPreparationId = nextPreview.preparationId
        setPreview(nextPreview)
        setPublishingNewVersion(managedInstall !== null)
        const cloud = auth.cloud
        setHasCloudAccount(Boolean(cloud?.displayName || cloud?.email))
      })
      .catch(async (cause) => {
        const preparationId = retainedPreparationId
        retainedPreparationId = null
        if (preparationId) {
          await window.api.skills.releaseShare(preparationId).catch((releaseCause) => {
            console.warn('[skills] failed preparation cleanup:', releaseCause)
          })
        }
        console.warn('[skills] share preparation failed:', cause)
        if (generation.current === current) {
          setError(
            nameTakenError(cause, bundleName) ??
              translate(
                'auto.components.skills.SkillShareDialog.prepareFailed',
                'Could not prepare this skill for sharing.'
              )
          )
        }
      })
      .finally(() => {
        if (!disposed && generation.current === current) {
          setPreparing(false)
        }
      })
    return () => {
      disposed = true
      if (generation.current === current) {
        generation.current += 1
      }
      if (retainedPreparationId) {
        const preparationId = retainedPreparationId
        retainedPreparationId = null
        void window.api.skills.releaseShare(preparationId).catch((cause) => {
          console.warn('[skills] share preparation cleanup failed:', cause)
        })
      }
    }
  }, [open, preparation, selectedSkills])

  useEffect(() => {
    if (!preview) {
      return
    }
    return window.api.skills.onShareProgress((next) => {
      if (next.preparationId === preview.preparationId) {
        setProgress(next)
      }
    })
  }, [preview])

  const close = async (): Promise<void> => {
    generation.current += 1
    onOpenChange(false)
    if (!preview || shareUrl) {
      return
    }
    await window.api.skills.releaseShare(preview.preparationId).catch((cause) => {
      console.warn('[skills] share preparation cleanup failed:', cause)
    })
  }

  const closeUnlessPublishing = (): void => {
    if (!publishing && !publishingRef.current) {
      void close()
    }
  }

  const uploadCancelledText = t(
    'auto.components.skills.SkillShareDialog.publishCancelled',
    'Upload cancelled. The prepared copy is still available to retry.'
  )

  const publish = async (): Promise<void> => {
    if (!preview || publishingRef.current) {
      return
    }
    publishingRef.current = true
    setPublishing(true)
    cancellationRequested.current = false
    setError(null)
    try {
      // Its distro may have started since: show it as a new version instead of publishing a second skill.
      const turnedUp =
        installUndecided.current && (await lookUpSkillShareInstall(selectedSkills)).install
      // Main can only cancel an upload that has started.
      if (cancellationRequested.current) {
        setError(uploadCancelledText)
      } else if (turnedUp) {
        keepReleaseNotes.current = true
        setPreparation((count) => count + 1)
      } else {
        const result = await window.api.skills.publishShare({
          preparationId: preview.preparationId,
          releaseNotes
        })
        if (result.status === 'ok') {
          setShareUrl(result.value.share.url)
        } else {
          setError(operationError(result.status))
        }
      }
    } catch (cause) {
      console.warn('[skills] publish failed:', cause)
      setError(
        cancellationRequested.current
          ? uploadCancelledText
          : (blockedByTeamError(cause) ??
              t(
                'auto.components.skills.SkillShareDialog.publishFailed',
                'Could not publish this skill. The prepared copy is still available to retry.'
              ))
      )
    }
    publishingRef.current = false
    cancellationRequested.current = false
    setCancelling(false)
    setPublishing(false)
  }

  const cancelPublish = async (): Promise<void> => {
    if (!preview || cancelling) {
      return
    }
    cancellationRequested.current = true
    setCancelling(true)
    try {
      await window.api.skills.cancelShare(preview.preparationId)
    } catch {
      cancellationRequested.current = false
      setCancelling(false)
      setError(
        t(
          'auto.components.skills.SkillShareDialog.cancelRequestFailed',
          'Orca could not send the cancellation request. The upload may still finish.'
        )
      )
    }
  }

  return {
    preview,
    hasCloudAccount,
    releaseNotes,
    setReleaseNotes,
    progress,
    shareUrl,
    error,
    preparing,
    publishing,
    cancelling,
    publishingNewVersion,
    publish,
    cancelPublish,
    close,
    closeUnlessPublishing
  }
}
