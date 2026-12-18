import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  offersAndroidDevice,
  type AndroidProjectContext
} from '../../../shared/emulator/android-project-sharing'
import type { AndroidViewerAccess } from '../../emulator/android/android-viewer-grants'
import type { RuntimeStore } from '../construction/runtime-store-contract'

type Store = Pick<RuntimeStore, 'getSettings' | 'getRepos' | 'onSettingsChanged'>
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
  const observe = store.onSettingsChanged?.bind(store)
  const allowed = () => {
    const settings = store.getSettings()
    const rule = settings.androidProjectDevices?.[key]
    if (
      !observe ||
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
    return offersAndroidDevice(rule, project, peer, projects)
  }
  return {
    peer,
    key: JSON.stringify([key, workspace, foreign?.workspace, foreign?.project]),
    allowed,
    observe: (changed) => {
      if (!observe) {
        throw new Error('This device host cannot monitor viewer access.')
      }
      return observe((updates) => {
        if (
          'androidProjectDevices' in updates ||
          'autoShareProjectEmulators' in updates ||
          'mobileEmulatorEnabled' in updates
        ) {
          changed()
        }
      })
    }
  }
}
