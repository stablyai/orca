import { assertEmulatorSettingsDesktop } from './emulator-host-settings'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import {
  offersAndroidDevice,
  type AndroidProjectContext
} from '../../../../../shared/emulator/android-project-sharing'
import {
  AndroidProjectOpenParams,
  AndroidProjectParams
} from '../../../../../shared/rpc-contract/emulator/emulator-params'
import { defineMethod, type RpcContext } from '../../core'
import { androidAudienceKey } from '../../../emulator/android-viewer-access'
import { emulatorViewerOf } from '../../../emulator/emulator-viewers'
import { sharedAndroidDevices } from '../../../../emulator/android/shared-android-devices'

const recentWorkspaces = new Map<string, AndroidProjectContext & { peer: string }>()

async function inventory(context: RpcContext, project: AndroidProjectContext) {
  const peer = context.pairedDeviceId
  if (!peer) {
    throw new Error('Project device discovery requires a paired host.')
  }
  const store = context.runtime.requireStore()
  const devices = await context.runtime.emulatorListDevices({})
  const settings = store.getSettings()
  const projects = new Set(
    store
      .getRepos()
      .filter(isRepoOnCatalogHost)
      .map((repo) => repo.gitRemoteIdentity?.canonicalKey)
      .filter((key): key is string => !!key)
  )
  return [...devices, ...sharedAndroidDevices.list()].filter((device) => {
    const key = androidAudienceKey(device)
    return (
      (settings.autoShareProjectEmulators !== false || !!settings.androidProjectDevices?.[key]) &&
      offersAndroidDevice(settings.androidProjectDevices?.[key], project, peer, projects)
    )
  })
}

export const PROJECT_ANDROID_METHODS = [
  defineMethod({
    name: 'emulator.requestingWorkspaces',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: (_, context) => {
      assertEmulatorSettingsDesktop(context)
      return [...recentWorkspaces.values()]
    }
  }),
  defineMethod({
    name: 'emulator.requestProjectAccess',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidProjectParams,
    handler: (project, context) => {
      const peer = context.pairedDeviceId
      if (!peer) {
        throw new Error('Device access requests require a paired desktop.')
      }
      const key = JSON.stringify([peer, project.workspace])
      const known = recentWorkspaces.has(key)
      recentWorkspaces.delete(key)
      recentWorkspaces.set(key, { ...project, peer })
      if (recentWorkspaces.size > 128) {
        const oldest = recentWorkspaces.keys().next().value
        if (oldest) {
          recentWorkspaces.delete(oldest)
        }
      }
      if (!known) {
        context.runtime.dispatchOwnerNotice(
          {
            id: `android-device-access-${peer}`,
            title: 'Emulator access requested',
            body: 'A paired workspace requested access. Review the request in Settings → Remote Orca servers.',
            phone: false
          },
          context.runtime.requireStore().getSettings().notifications
        )
      }
      return { requested: true }
    }
  }),
  defineMethod({
    name: 'emulator.projectDevices',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidProjectParams,
    handler: (project, context) => inventory(context, project)
  }),
  defineMethod({
    name: 'emulator.openProjectDevice',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidProjectOpenParams,
    handler: async ({ device, ...project }, context) => {
      const row = (await inventory(context, project)).find((d) => d.id === device)
      if (row?.isAvailable === false) {
        throw new Error(row.availabilityError || 'This device is unavailable.')
      }
      if (!row) {
        throw new Error(
          'The device host does not offer this device to this workspace. Check Remote Orca servers settings on its host.'
        )
      }
      if (row.detail === 'shared') {
        const streamUrl = await sharedAndroidDevices.get(device).open()
        return {
          attached: true,
          info: {
            deviceUdid: device,
            displayName: row.name,
            backend: row.backend,
            streamUrl,
            wsUrl: streamUrl
              .replace(/^http:/, 'ws:')
              .replace('/stream.scrcpy', '/control.scrcpy')
              .replace('/stream.avcc', '/control.simulator')
          }
        }
      }
      const result = await context.runtime.emulatorAttach(
        {
          device,
          backend: row.backend,
          pairedAndroidVideo: row.backend === 'android',
          focus: false
        },
        emulatorViewerOf(context, project)
      )
      return result.info ? { ...result, info: { ...result.info, displayName: row.name } } : result
    }
  })
]
