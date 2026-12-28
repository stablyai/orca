import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SkillCloudOwnedShare } from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { translate } from '@/i18n/i18n'

function reconnectError(): string {
  return translate(
    'auto.components.settings.shareSkills.linksReconnect',
    'Sign in again to manage shared links.'
  )
}

function revokeError(status: string | null): string {
  return status === 'reconnect-required'
    ? reconnectError()
    : translate(
        'auto.components.settings.shareSkills.revokeFailed',
        'Orca could not revoke this link.'
      )
}

function refreshStatusError(status: string | null): string {
  // Retry cannot fix an expired sign-in, so keep the actionable guidance.
  return status === 'reconnect-required'
    ? reconnectError()
    : translate(
        'auto.components.skills.SkillSharedLinksView.refreshFailed',
        "Couldn't refresh links"
      )
}

export type OwnedSkillShares = {
  shares: SkillCloudOwnedShare[]
  loading: boolean
  error: string | null
  busyShareIds: ReadonlySet<string>
  refresh: () => void
  revoke: (share: SkillCloudOwnedShare) => Promise<void>
}

export function useOwnedSkillShares(): OwnedSkillShares {
  const [shares, setShares] = useState<SkillCloudOwnedShare[]>([])
  const [loading, setLoading] = useState(true)
  const [busyShareIds, setBusyShareIds] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const revokedDuringLoad = useRef<Set<string> | null>(null)
  const pendingRevokes = useRef(new Set<string>())

  const load = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    const revokedIds = new Set<string>()
    revokedDuringLoad.current = revokedIds
    const reportError = (status: string | null): void => {
      if (generation.current === current) {
        setError(refreshStatusError(status))
      }
    }
    setLoading(true)
    try {
      const operation = await window.api.skills.listOwnedShares()
      if (generation.current !== current) {
        return
      }
      if (operation.status !== 'ok') {
        reportError(operation.status)
        return
      }
      setShares(operation.value.filter((share) => !revokedIds.has(share.id)))
      setError(null)
    } catch {
      reportError(null)
    } finally {
      if (generation.current === current) {
        revokedDuringLoad.current = null
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    return () => {
      generation.current += 1
      revokedDuringLoad.current = null
    }
  }, [load])

  const revoke = useCallback(async (share: SkillCloudOwnedShare): Promise<void> => {
    const pending = pendingRevokes.current
    if (pending.has(share.id)) {
      return
    }
    pending.add(share.id)
    setBusyShareIds(new Set(pending))
    try {
      const operation = await window.api.skills.revokeShare(share.id)
      if (operation.status !== 'ok') {
        // The list is still good, so a failed unshare must not replace it.
        toast.error(revokeError(operation.status))
        return
      }
      revokedDuringLoad.current?.add(share.id)
      setShares((current) => current.filter((candidate) => candidate.id !== share.id))
      toast.success(translate('auto.components.settings.shareSkills.linkRevoked', 'Link revoked'))
    } catch {
      toast.error(revokeError(null))
    } finally {
      pending.delete(share.id)
      setBusyShareIds(new Set(pending))
    }
  }, [])

  return {
    shares,
    loading,
    error,
    busyShareIds,
    refresh: () => void load(),
    revoke
  }
}
