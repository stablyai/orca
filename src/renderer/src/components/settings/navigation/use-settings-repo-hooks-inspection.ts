import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useEffect, useRef, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { isPairedRuntimeHostId } from '@/runtime/repo-hooks/remote-orca-hook-trust'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'

export type SettingsRepoHooksEntry = {
  hasHooks: boolean
  hooks: OrcaHooks | null
  mayNeedUpdate: boolean
  inspectionError?: boolean
}

export type SettingsRepoHooksMap = Record<string, SettingsRepoHooksEntry>

// A stopped WSL distro's repo stays "checking"; re-ask soon, and whenever the window comes back.
const UNREAD_HOOKS_RETRY_MS = 10_000
const MAX_PAIRED_HOOKS_RETRIES = 3
const PERMANENT_HOOKS_RPC_ERROR_CODES = [
  'repo_not_found',
  'selector_ambiguous',
  'invalid_argument',
  'forbidden',
  'permission_denied'
] as const

function isPermanentHooksRpcError(error: unknown): boolean {
  return (
    isMethodMissing(error, HOSTS_BEFORE.v1_4_3) ||
    PERMANENT_HOOKS_RPC_ERROR_CODES.some((code) => hasRuntimeRpcErrorCode(error, code))
  )
}

function onceOnRetrySignal(retry: () => void): () => void {
  let fired = false
  const fire = (): void => {
    if (!fired && document.visibilityState !== 'hidden') {
      fired = true
      dispose()
      retry()
    }
  }
  const timer = setTimeout(fire, UNREAD_HOOKS_RETRY_MS)
  window.addEventListener('focus', fire)
  document.addEventListener('visibilitychange', fire)
  function dispose(): void {
    clearTimeout(timer)
    window.removeEventListener('focus', fire)
    document.removeEventListener('visibilitychange', fire)
  }
  return dispose
}

function onceOnFocus(retry: () => void): () => void {
  let fired = false
  const fire = (): void => {
    if (!fired && document.visibilityState !== 'hidden') {
      fired = true
      window.removeEventListener('focus', fire)
      retry()
    }
  }
  window.addEventListener('focus', fire)
  return () => {
    window.removeEventListener('focus', fire)
  }
}

export function useSettingsRepoHooksInspection(args: {
  repos: readonly Repo[]
  neededRepos: readonly Repo[]
  repoHooksRequestSeqRef: { current: number }
  setRepoHooksMap: React.Dispatch<React.SetStateAction<SettingsRepoHooksMap>>
}): void {
  const { repos, neededRepos, repoHooksRequestSeqRef, setRepoHooksMap } = args
  const [unreadHooksRetryTick, setUnreadHooksRetryTick] = useState(0)
  // On a retry, only repos whose distro/host refused the last check are asked again.
  const unreadHooksRef = useRef<ReadonlySet<string> | null>(null)
  const pairedHookRetriesRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    const repoHostIdentitySet = new Set<string>(repos.map(getRepoHostIdentity))
    setRepoHooksMap((previous) => {
      const next: SettingsRepoHooksMap = Object.fromEntries(
        Object.entries(previous).filter(([identity]) => repoHostIdentitySet.has(identity))
      )
      return Object.keys(next).length === Object.keys(previous).length ? previous : next
    })
  }, [repos, setRepoHooksMap])

  useEffect(() => {
    if (neededRepos.length === 0) {
      return
    }
    let stale = false
    let disposeRetry: (() => void) | null = null
    const abortController = new AbortController()
    const requestSeq = ++repoHooksRequestSeqRef.current
    const liveRepoHostIdentities = new Set<string>(repos.map(getRepoHostIdentity))
    const retryOnly = unreadHooksRef.current
    unreadHooksRef.current = null
    if (!retryOnly) {
      pairedHookRetriesRef.current.clear()
    }
    const unread = new Set<string>()
    const focusRetry = new Set<string>()
    const recordInspectionError = (repoHostIdentity: string): void => {
      setRepoHooksMap((previous) => {
        if (!liveRepoHostIdentities.has(repoHostIdentity) || previous[repoHostIdentity]) {
          return previous
        }
        return {
          ...previous,
          [repoHostIdentity]: {
            hasHooks: false,
            hooks: null,
            mayNeedUpdate: false,
            inspectionError: true
          }
        }
      })
    }

    void Promise.all(
      neededRepos
        .filter((repo) => !retryOnly || retryOnly.has(getRepoHostIdentity(repo)))
        .map(async (repo) => {
          const repoHostIdentity = getRepoHostIdentity(repo)
          const hostId = getRepoExecutionHostId(repo)
          try {
            // Showing Settings is no act on the repo's WSL distro.
            const result = await checkRuntimeHooks(hostId, repo.id, {
              background: true,
              signal: abortController.signal
            })
            if (stale || requestSeq !== repoHooksRequestSeqRef.current) {
              return
            }
            // Unread is not "no orca.yaml": leave the pane checking rather than offer local-only commands.
            if (result.unavailable) {
              unread.add(repoHostIdentity)
              return
            }
            pairedHookRetriesRef.current.delete(repoHostIdentity)
            if (result.status === 'error' && isPairedRuntimeHostId(hostId)) {
              recordInspectionError(repoHostIdentity)
              return
            }
            setRepoHooksMap((previous) => {
              if (!liveRepoHostIdentities.has(repoHostIdentity)) {
                return previous
              }
              return { ...previous, [repoHostIdentity]: result }
            })
          } catch (error) {
            if (stale || requestSeq !== repoHooksRequestSeqRef.current) {
              return
            }
            if (isPairedRuntimeHostId(hostId)) {
              const retries = pairedHookRetriesRef.current.get(repoHostIdentity) ?? 0
              if (!isPermanentHooksRpcError(error) && retries < MAX_PAIRED_HOOKS_RETRIES) {
                pairedHookRetriesRef.current.set(repoHostIdentity, retries + 1)
                unread.add(repoHostIdentity)
              } else {
                pairedHookRetriesRef.current.delete(repoHostIdentity)
                recordInspectionError(repoHostIdentity)
                if (!isPermanentHooksRpcError(error)) {
                  focusRetry.add(repoHostIdentity)
                }
              }
              return
            }
            setRepoHooksMap((previous) => {
              if (!liveRepoHostIdentities.has(repoHostIdentity) || previous[repoHostIdentity]) {
                return previous
              }
              return {
                ...previous,
                [repoHostIdentity]: { hasHooks: false, hooks: null, mayNeedUpdate: false }
              }
            })
          }
        })
    ).then(() => {
      if (stale) {
        return
      }
      if (unread.size > 0) {
        disposeRetry = onceOnRetrySignal(() => {
          unreadHooksRef.current = unread
          setUnreadHooksRetryTick((tick) => tick + 1)
        })
      } else if (focusRetry.size > 0) {
        // Recover once the user returns to the window without background timer polling.
        disposeRetry = onceOnFocus(() => {
          unreadHooksRef.current = focusRetry
          setUnreadHooksRetryTick((tick) => tick + 1)
        })
      }
    })

    return () => {
      stale = true
      abortController.abort()
      disposeRetry?.()
    }
  }, [neededRepos, repoHooksRequestSeqRef, repos, setRepoHooksMap, unreadHooksRetryTick])
}
