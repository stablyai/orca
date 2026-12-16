// Shows each queued "this project runs on Windows" notice once, whichever path added the repo
// (Add Project, clone, create, CLI, mobile), then drops its id so it never shows again.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { normalizeGlobalWindowsRuntimeDefault } from '../../../../shared/execution-host/project-runtime-preference'
import {
  showWslHostWindowsDriveFolderUpdateRequired,
  wslHostServesWindowsDriveFolders
} from '@/lib/workspace/creation/wsl-host-windows-drive-folder'
import { selectWslHostsTakeNewWork } from '../settings/general/project-runtime/use-wsl-runtime-retired'
import {
  showWslRuntimeRetiredNotice,
  wslRuntimeRetiredNoticeHost
} from './wsl-runtime-retired-notice'

const EMPTY: readonly string[] = []
// A notice is shown while its id's removal is still saving; this keeps it from showing twice.
const shown = new Set<string>()

export default function WslRuntimeRetiredNotices(): null {
  const queued = useAppStoreKey(
    'settings',
    (settings) => settings?.wslRuntimeRetiredNoticeRepoIds ?? EMPTY
  )
  // The id can arrive before its repo does; showing waits for the repo.
  const repos = useAppStoreKey('repos')
  // A notice queued while the desktop was closed waits for the host catalog, so its host-folder
  // offer isn't missed for a host that simply hasn't loaded yet.
  const hostsKnown = useAppStoreFields(
    ['runtimeEnvironmentCatalogHydrated', 'wslHostServerFiles'],
    (s) => s.runtimeEnvironmentCatalogHydrated && s.wslHostServerFiles !== 'unknown'
  )
  useEffect(() => {
    if (!hostsKnown) {
      return
    }
    const state = useAppStore.getState()
    const ready = queued.flatMap((id) => {
      const repo = repos.find(
        (entry) => entry.id === id && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
      )
      return repo && !shown.has(id) ? [repo] : []
    })
    if (ready.length === 0) {
      return
    }
    const globalDefault = normalizeGlobalWindowsRuntimeDefault(
      state.settings?.localWindowsRuntimeDefault
    )
    const host = wslRuntimeRetiredNoticeHost(
      state.runtimeEnvironments,
      globalDefault.kind === 'wsl' ? globalDefault.distro : null,
      selectWslHostsTakeNewWork(state)
    )
    for (const repo of ready) {
      shown.add(repo.id)
      showWslRuntimeRetiredNotice({
        repo,
        host,
        deps: {
          servesWindowsDriveFolders: wslHostServesWindowsDriveFolders,
          addRepoPath: (path, kind, options) =>
            useAppStore.getState().addRepoPath(path, kind, options),
          onUpdateRequired: showWslHostWindowsDriveFolderUpdateRequired
        }
      })
    }
    // Main removes only these ids, so one it queued after this render is kept.
    void window.api.wslDriveProject.ackRetiredNotices(ready.map((repo) => repo.id))
  }, [queued, repos, hostsKnown])
  return null
}
