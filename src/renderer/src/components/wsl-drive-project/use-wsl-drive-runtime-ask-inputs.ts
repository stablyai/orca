// The ask's inputs: a clock refreshed on focus, drive answers for WSL projects only, and the account-hold release.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { DriveShares } from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import {
  accountHoldReleaseReady,
  releaseAccountHold
} from '../../../../shared/wsl-move/wsl-drive-runtime-global-switch'

const NO_SHARES: DriveShares = {}

/** Now, read at mount, on every window focus (so a lapsed "Not now" returns without polling), and on each saved answer. */
export function useFocusClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const refresh = (): void => setNow(Date.now())
    window.addEventListener('focus', refresh)
    // A snooze is stamped with the click's time; read with the mount's older clock it looks further out than 7 days and lapsed.
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.settings?.wslDriveRuntimeAsk !== previous.settings?.wslDriveRuntimeAsk) {
        refresh()
      }
    })
    return () => {
      window.removeEventListener('focus', refresh)
      unsubscribe()
    }
  }, [])
  return now
}

/** Answers for `letters` (comma-joined); none asked, so nothing spawns, when no WSL project sits off C:. */
export function useDriveShares(letters: string, now: number): DriveShares | null {
  const [fetched, setFetched] = useState<{ letters: string; shares: DriveShares } | null>(null)
  useEffect(() => {
    if (!letters) {
      return
    }
    let live = true
    // Main caches its answers for the session, so a focus refresh doesn't spawn again.
    void window.api.wslDriveProject
      .mappedDrives(letters.split(','))
      .then((answers) => {
        if (live) {
          setFetched({
            letters,
            shares: Object.fromEntries(answers.map((a) => [a.letter.toUpperCase(), a.share]))
          })
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [letters, now])
  if (!letters) {
    return NO_SHARES
  }
  return fetched?.letters === letters ? fetched.shares : null
}

export function useWorktreePathsByRepo(): Readonly<Record<string, readonly string[]>> {
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(worktreesByRepo).map(([id, list]) => [id, list.map((w) => w.path)])
      ),
    [worktreesByRepo]
  )
}

/** Releases a held account target whenever projects or settings change, wherever the last WSL project left. */
export function useReleaseAccountHold(
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
): void {
  const projects = useAppStoreKey('projects')
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  // A degraded startup forces the session ready over a possibly empty catalog; only a full one counts.
  const sessionReady = useAppStore(shouldPersistWorkspaceSession)
  const saving = useRef(false)
  useEffect(() => {
    // Releasing deletes the hold record, so wait until no WSL project can still be loading.
    if (
      saving.current ||
      !accountHoldReleaseReady({ sessionReady, projects, repos, worktreePathsByRepo })
    ) {
      return
    }
    const release = releaseAccountHold({ projects, repos, settings, worktreePathsByRepo })
    if (!release) {
      return
    }
    saving.current = true
    void useAppStore
      .getState()
      .updateSettingsOrThrow(release)
      .catch((error: unknown) =>
        console.warn('[wsl-drive-runtime-ask] Releasing the hold failed', error)
      )
      .finally(() => {
        saving.current = false
      })
  }, [sessionReady, projects, repos, settings, worktreePathsByRepo])
}
