import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { SkillCloudOwnedShare } from '#shared/skills/sharing/skill-cloud-contract'
import { translate } from '@/i18n/i18n'

function reconnectError(): string {
  return translate(
    'auto.components.settings.shareSkills.linksReconnect',
    'Sign in again to manage shared links.'
  )
}

function revokeStatusError(status: string): string {
  return status === 'reconnect-required'
    ? reconnectError()
    : translate(
        'auto.components.settings.shareSkills.linksUnavailable',
        'Shared links are unavailable right now.'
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
  /** Package ids, not share ids: deleting a package removes all its links. */
  pendingPackageDeletes: StoreApi<ReadonlySet<string>>
  refresh: () => void
  packageDeleted: (packageId: string) => void
  revoke: (share: SkillCloudOwnedShare) => Promise<void>
}

type SharedLinksError = { generation: number; message: string; needsSignIn: boolean }

export function useOwnedSkillShares(): OwnedSkillShares {
  const [shares, setShares] = useState<SkillCloudOwnedShare[]>([])
  const [loading, setLoading] = useState(true)
  const [busyShareIds, setBusyShareIds] = useState<ReadonlySet<string>>(() => new Set())
  // Rows unmount while an error shows; a store keeps their deletes without re-rendering every row.
  const [pendingPackageDeletes] = useState(() => createStore<ReadonlySet<string>>(() => new Set()))
  const [error, setError] = useState<SharedLinksError | null>(null)
  const generation = useRef(0)
  const revokedDuringLoad = useRef<Set<string> | null>(null)
  const pendingRevokes = useRef(new Set<string>())

  const load = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    const revokedIds = new Set<string>()
    revokedDuringLoad.current = revokedIds
    const reportError = (status: string | null): void => {
      if (generation.current === current) {
        const message = refreshStatusError(status)
        // Sign-in guidance outranks a same-generation revoke error; only signing in fixes both.
        const needsSignIn = status === 'reconnect-required'
        setError((previous) =>
          !needsSignIn && previous?.generation === current
            ? previous
            : { generation: current, message, needsSignIn }
        )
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
      // A revoke that failed during this refresh still needs a newer inventory read.
      setError((previous) => (previous && previous.generation < current ? null : previous))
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
    const reportError = (message: string, needsSignIn: boolean): void => {
      const current = generation.current
      setError((previous) =>
        previous?.needsSignIn && previous.generation === current
          ? previous
          : { generation: current, message, needsSignIn }
      )
    }
    try {
      const operation = await window.api.skills.revokeShare(share.id)
      if (operation.status !== 'ok') {
        reportError(revokeStatusError(operation.status), operation.status === 'reconnect-required')
        return
      }
      revokedDuringLoad.current?.add(share.id)
      setShares((current) => current.filter((candidate) => candidate.id !== share.id))
      toast.success(translate('auto.components.settings.shareSkills.linkRevoked', 'Link revoked'))
    } catch {
      reportError(
        translate(
          'auto.components.settings.shareSkills.revokeFailed',
          'Orca could not revoke this link.'
        ),
        false
      )
    } finally {
      pending.delete(share.id)
      setBusyShareIds(new Set(pending))
    }
  }, [])

  return {
    shares,
    loading,
    error: error?.message ?? null,
    busyShareIds,
    pendingPackageDeletes,
    refresh: () => void load(),
    // Deleting a package kills all its links, so drop every row now instead of after the reload.
    packageDeleted: (packageId) => {
      setShares((current) => current.filter((share) => share.packageId !== packageId))
      void load()
    },
    revoke
  }
}
