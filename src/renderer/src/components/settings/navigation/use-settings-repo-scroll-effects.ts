import { useEffect, useRef, useState } from 'react'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import type { SettingsInteractionController } from '../page/use-settings-interaction-controller'
import type { SettingsNavigationModel } from './use-settings-navigation-model'
import type { SettingsTerminalModel } from '../page/use-settings-terminal-model'
import { useSettingsPendingTargetEffect } from './use-settings-pending-target-effect'

// A stopped WSL distro's repo stays "checking"; re-ask soon, and whenever the window comes back.
const UNREAD_HOOKS_RETRY_MS = 10_000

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

export function useSettingsRepoScrollEffects(
  model: SettingsStoreModel,
  interactions: SettingsInteractionController,
  navigation: SettingsNavigationModel,
  terminal: SettingsTerminalModel
): void {
  const { repos, setRepoHooksMap } = model
  const { repoHooksRequestSeqRef } = interactions
  const { neededRepos } = terminal
  const [unreadHooksRetryTick, setUnreadHooksRetryTick] = useState(0)
  // On a retry, only repos whose distro refused the last check are asked again.
  const unreadHooksRef = useRef<ReadonlySet<string> | null>(null)

  useEffect(() => {
    const repoHostIdentitySet = new Set<string>(repos.map(getRepoHostIdentity))
    setRepoHooksMap((previous) => {
      const next = Object.fromEntries(
        Object.entries(previous).filter(([identity]) => repoHostIdentitySet.has(identity))
      ) as Record<string, { hasHooks: boolean; hooks: OrcaHooks | null; mayNeedUpdate: boolean }>
      return Object.keys(next).length === Object.keys(previous).length ? previous : next
    })
  }, [repos, setRepoHooksMap])

  useEffect(() => {
    if (neededRepos.length === 0) {
      return
    }

    let stale = false
    let disposeRetry: (() => void) | null = null
    const requestSeq = ++repoHooksRequestSeqRef.current
    const liveRepoHostIdentities = new Set(repos.map(getRepoHostIdentity))
    const retryOnly = unreadHooksRef.current
    unreadHooksRef.current = null
    const unread = new Set<string>()

    void Promise.all(
      neededRepos
        .filter((repo) => !retryOnly || retryOnly.has(getRepoHostIdentity(repo)))
        .map(async (repo) => {
          const repoHostIdentity = getRepoHostIdentity(repo)
          try {
            const hostId = getRepoExecutionHostId(repo)
            // Showing Settings is no act on the repo's WSL distro (E9).
            const result = await checkRuntimeHooks(hostId, repo.id, { background: true })
            if (stale || requestSeq !== repoHooksRequestSeqRef.current) {
              return
            }
            // Unread is not "no orca.yaml": leave the pane checking rather than offer local-only commands.
            if (result.unavailable) {
              unread.add(repoHostIdentity)
              return
            }
            setRepoHooksMap((previous) => {
              if (!liveRepoHostIdentities.has(repoHostIdentity)) {
                return previous
              }
              return { ...previous, [repoHostIdentity]: result }
            })
          } catch {
            // Retain known hook settings through transient read failures.
            if (stale || requestSeq !== repoHooksRequestSeqRef.current) {
              return
            }
            setRepoHooksMap((previous) => {
              if (!liveRepoHostIdentities.has(repoHostIdentity)) {
                return previous
              }
              if (previous[repoHostIdentity]) {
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
      if (!stale && unread.size > 0) {
        disposeRetry = onceOnRetrySignal(() => {
          unreadHooksRef.current = unread
          setUnreadHooksRetryTick((tick) => tick + 1)
        })
      }
    })

    return () => {
      stale = true
      disposeRetry?.()
    }
  }, [neededRepos, repoHooksRequestSeqRef, repos, setRepoHooksMap, unreadHooksRetryTick])

  useSettingsPendingTargetEffect(model, interactions, navigation)
}
