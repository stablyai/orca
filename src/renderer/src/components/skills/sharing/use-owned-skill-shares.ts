import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SkillCloudOwnedShare } from '../../../../../shared/skills/sharing/skill-cloud-contract'
import { translate } from '@/i18n/i18n'

function inventoryError(status: string): string {
  return status === 'reconnect-required'
    ? translate(
        'auto.components.settings.shareSkills.linksReconnect',
        'Sign in again to manage shared links.'
      )
    : translate(
        'auto.components.settings.shareSkills.linksUnavailable',
        'Shared links are unavailable right now.'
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
    setLoading(true)
    setError(null)
    try {
      const operation = await window.api.skills.listOwnedShares()
      if (generation.current !== current) {
        return
      }
      if (operation.status !== 'ok') {
        if (revokedIds.size === 0) {
          setError(inventoryError(operation.status))
        }
        return
      }
      setShares(operation.value.filter((share) => !revokedIds.has(share.id)))
    } catch {
      if (generation.current === current && revokedIds.size === 0) {
        setError(inventoryError('unavailable'))
      }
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
    setError(null)
    try {
      const operation = await window.api.skills.revokeShare(share.id)
      if (operation.status !== 'ok') {
        setError(inventoryError(operation.status))
        return
      }
      revokedDuringLoad.current?.add(share.id)
      setShares((current) => current.filter((candidate) => candidate.id !== share.id))
      toast.success(translate('auto.components.settings.shareSkills.linkRevoked', 'Link revoked'))
    } catch {
      setError(
        translate(
          'auto.components.settings.shareSkills.revokeFailed',
          'Orca could not revoke this link.'
        )
      )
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
