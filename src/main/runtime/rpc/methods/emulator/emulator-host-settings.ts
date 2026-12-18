import { defineMethod, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { emulatorHostPreferences } from '../../../../../shared/emulator/emulator-host-preferences'
import {
  EmulatorHostUpdate,
  EmulatorRuleChange
} from '../../../../../shared/rpc-contract/emulator/emulator-host-settings-params'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'

export function assertEmulatorSettingsDesktop(context: RpcContext) {
  if (
    !isPersonCaller(context) ||
    context.plugin ||
    context.clientKind === 'mobile' ||
    (context.callerScope?.kind === 'runtime-paired' && context.callerScope.browser)
  ) {
    throw new Error('Manage device sharing in Orca desktop settings.')
  }
}

export const EMULATOR_HOST_SETTINGS_METHODS = [
  defineMethod({
    name: 'emulator.hostPreferences',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: (_, context) => {
      assertEmulatorSettingsDesktop(context)
      const store = context.runtime.requireStore()
      return {
        settings: emulatorHostPreferences(store.getSettings()),
        projects: store
          .getRepos()
          .filter(isRepoOnCatalogHost)
          .flatMap((r) => (r.gitRemoteIdentity ? [r.gitRemoteIdentity.canonicalKey] : []))
      }
    }
  }),
  defineMethod({
    name: 'emulator.updateHostPreferences',
    permission: 'host-admin',
    share: 'not-shared',
    params: EmulatorHostUpdate,
    handler: async (patch, context) => {
      assertEmulatorSettingsDesktop(context)
      const store = context.runtime.requireStore()
      if (!store.updateSettingsAndFlush) {
        throw new Error('This host cannot save device preferences.')
      }
      return emulatorHostPreferences(
        await store.updateSettingsAndFlush(patch, { notifyListeners: true })
      )
    }
  }),
  defineMethod({
    name: 'emulator.setDeviceAudience',
    permission: 'host-admin',
    share: 'not-shared',
    params: EmulatorRuleChange,
    handler: async ({ device, rule }, context) => {
      assertEmulatorSettingsDesktop(context)
      const store = context.runtime.requireStore()
      if (!store.updateSettingsAndFlush) {
        throw new Error('This host cannot save device preferences.')
      }
      // Another desktop may edit a different device between reading the map and flushing it.
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = store.getSettings().androidProjectDevices
        const rules = { ...before }
        if (rule) {
          rules[device] = rule
        } else {
          delete rules[device]
        }
        let applied = false
        const settings = await store.updateSettingsAndFlush(
          { androidProjectDevices: rules },
          {
            notifyListeners: true,
            shouldUpdate: (current) => {
              applied = current.androidProjectDevices === before
              return applied
            }
          }
        )
        if (applied) {
          return emulatorHostPreferences(settings)
        }
      }
      throw new Error('Device audiences changed on another desktop. Refresh and try again.')
    }
  })
]
