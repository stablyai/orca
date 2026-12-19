import { savedWorkspaceCatalog } from '../../persistence/profile-save-domains'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  offersAndroidDevice,
  type AndroidProjectContext
} from '../../../shared/emulator/android-project-sharing'
import type { AndroidViewerAccess } from '../../emulator/android/android-viewer-grants'
import type { RuntimeStore } from '../construction/runtime-store-contract'

type Store = Pick<
  RuntimeStore,
  | 'getPendingAndroidAudienceBaseline'
  | 'getSettings'
  | 'getRepos'
  | 'onSettingsChanged'
  | 'onStateWritten'
>
type Device = { id: string; name: string; detail?: string }

export function androidAudienceKey(device: Device) {
  return device.detail === 'avd' || device.detail === 'emulator' ? device.name : device.id
}

export function androidViewerAccess(
  store: Store,
  peer: string,
  device: Device,
  workspace: string | undefined,
  foreign?: AndroidProjectContext
): AndroidViewerAccess {
  const key = androidAudienceKey(device)
  const writes = store.onStateWritten?.bind(store)
  const observe = store.onSettingsChanged?.bind(store)
  const allowed = () => {
    if (!writes || !observe || !store.getPendingAndroidAudienceBaseline) {
      return false
    }
    const settings = store.getSettings()
    const rule = settings.androidProjectDevices?.[key]
    if (
      settings.mobileEmulatorEnabled === false ||
      (!rule && settings.autoShareProjectEmulators === false)
    ) {
      return false
    }
    const repos = store.getRepos().filter(isRepoOnCatalogHost)
    // A workspace on this server always uses its own resolved repository identity.
    const project = foreign ?? {
      workspace: workspace ?? '',
      project: workspace
        ? repos.find((repo) => repo.id === getRepoIdFromWorktreeId(workspace))?.gitRemoteIdentity
            ?.canonicalKey
        : undefined
    }
    const projects = new Set(
      repos.flatMap((r) => (r.gitRemoteIdentity ? [r.gitRemoteIdentity.canonicalKey] : []))
    )
    const previous = store.getPendingAndroidAudienceBaseline()
    if (previous) {
      const saved = previous.androidProjectDevices?.[key]
      if (
        previous.mobileEmulatorEnabled === false ||
        (!saved && previous.autoShareProjectEmulators === false) ||
        !offersAndroidDevice(saved, project, peer, projects)
      ) {
        return false
      }
    }
    return offersAndroidDevice(rule, project, peer, projects)
  }
  return {
    peer,
    key: JSON.stringify([key, workspace, foreign?.workspace, foreign?.project]),
    allowed,
    observe: (changed) => {
      if (!writes || !observe) {
        throw new Error('This device host cannot monitor viewer access.')
      }
      const unsubscribe = observe((updates) => {
        if (
          'androidProjectDevices' in updates ||
          'autoShareProjectEmulators' in updates ||
          'mobileEmulatorEnabled' in updates
        ) {
          changed()
        }
      })
      const stop = writes((domains) => {
        if (savedWorkspaceCatalog(domains) || domains?.includes('settings')) {
          changed()
        }
      })
      return () => {
        stop()
        unsubscribe()
      }
    }
  }
}
