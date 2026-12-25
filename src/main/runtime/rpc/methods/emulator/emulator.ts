import { AndroidReverseParams } from '../../../../../shared/rpc-contract/emulator/android-reverse-params'
import { EMULATOR_HOST_SETTINGS_METHODS } from './emulator-host-settings'
import { PROJECT_ANDROID_METHODS } from './project-android-devices'
import { sharedAndroidDevices } from '../../../../emulator/android/shared-android-devices'
import { SHARED_ANDROID_METHODS } from './shared-android-devices'
import { defineMethod } from '../../core'
import path from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  AddFileParams,
  AttachParams,
  AxParams,
  ButtonParams,
  CloseEmulatorTabParams,
  EmulatorAvailabilityParams,
  EmulatorKeyboardParams,
  EmulatorListDevicesParams,
  EmulatorListSimulatorsParams,
  EmulatorRepairInputParams,
  EmulatorUnregisterActiveParams,
  ExecParams,
  GestureParams,
  KeyParams,
  KillParams,
  LaunchParams,
  ListParams,
  LogcatParams,
  OpenUrlParams,
  PermissionsParams,
  ReadCaptureParams,
  RotateParams,
  ScreenshotParams,
  ShutdownParams,
  TapParams,
  TypeParams,
  WorktreeParam
} from '../../../../../shared/rpc-contract/emulator/emulator-params'
import { emulatorViewerOf } from '../../../emulator/emulator-viewers'

const InstallParams = lazyZodSchema(() =>
  z.object({
    path: z.string().refine((value) => path.isAbsolute(value), {
      message: 'path must be absolute'
    }),
    reinstall: z.boolean().optional(),
    device: z.string().optional(),
    emulator: z.string().optional(),
    worktree: z.string().optional()
  })
)

export const EMULATOR_METHODS = [
  ...EMULATOR_HOST_SETTINGS_METHODS,
  defineMethod({
    name: 'emulator.androidReverse',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidReverseParams,
    handler: async (params, { runtime }) => {
      if (runtime.requireStore().getSettings().mobileEmulatorEnabled === false) {
        throw new Error('Mobile emulator support is disabled on this host.')
      }
      return runtime.emulatorAndroidReverse(params)
    }
  }),
  ...PROJECT_ANDROID_METHODS,
  ...SHARED_ANDROID_METHODS,
  defineMethod({
    name: 'emulator.list',
    permission: 'workspace',
    share: 'not-shared',
    params: ListParams,
    handler: async (params, { runtime }) => runtime.emulatorList(params)
  }),
  defineMethod({
    name: 'emulator.attach',
    permission: 'workspace',
    share: 'not-shared',
    params: AttachParams,
    handler: async (params, context) =>
      context.runtime.emulatorAttach(params, emulatorViewerOf(context))
  }),
  defineMethod({
    name: 'emulator.tap',
    permission: 'workspace',
    share: 'not-shared',
    params: TapParams,
    handler: async (params, { runtime }) => runtime.emulatorTap(params)
  }),
  defineMethod({
    name: 'emulator.gesture',
    permission: 'workspace',
    share: 'not-shared',
    params: GestureParams,
    handler: async (params, { runtime }) => runtime.emulatorGesture(params)
  }),
  defineMethod({
    name: 'emulator.type',
    permission: 'workspace',
    share: 'not-shared',
    params: TypeParams,
    handler: async (params, { runtime }) => runtime.emulatorType(params)
  }),
  defineMethod({
    name: 'emulator.key',
    permission: 'workspace',
    share: 'not-shared',
    params: KeyParams,
    handler: async (params, { runtime }) => runtime.emulatorKey(params)
  }),
  defineMethod({
    name: 'emulator.button',
    permission: 'workspace',
    share: 'not-shared',
    params: ButtonParams,
    handler: async (params, { runtime }) => runtime.emulatorButton(params)
  }),
  defineMethod({
    name: 'emulator.syncKeyboardLayout',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeParam,
    handler: async (params, { runtime }) => runtime.emulatorSyncKeyboardLayout(params)
  }),
  defineMethod({
    name: 'emulator.checkInput',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeParam,
    handler: async (params, { runtime }) => runtime.emulatorCheckInput(params)
  }),
  defineMethod({
    name: 'emulator.repairInput',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorRepairInputParams,
    handler: async (params, { runtime }) => runtime.emulatorRepairInput(params)
  }),
  defineMethod({
    name: 'emulator.keyboard',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorKeyboardParams,
    handler: async (params, { runtime }) => runtime.emulatorKeyboard(params)
  }),
  defineMethod({
    name: 'emulator.rotate',
    permission: 'workspace',
    share: 'not-shared',
    params: RotateParams,
    handler: async (params, { runtime }) => runtime.emulatorRotate(params)
  }),
  defineMethod({
    name: 'emulator.exec',
    permission: 'workspace',
    share: 'not-shared',
    params: ExecParams,
    handler: async (params, { runtime }) => runtime.emulatorExec(params)
  }),
  defineMethod({
    name: 'emulator.kill',
    permission: 'workspace',
    share: 'not-shared',
    params: KillParams,
    handler: async (params, context) =>
      context.runtime.emulatorKill({
        ...params,
        // The tabs are the host's; a teammate's kill leaves them open.
        closeTab: params.closeTab && emulatorViewerOf(context).showsHostWindow
      })
  }),
  defineMethod({
    name: 'emulator.listTabs',
    permission: 'workspace',
    share: 'not-shared',
    params: ListParams,
    handler: async (params, { runtime }) => runtime.emulatorListTabs(params)
  }),
  defineMethod({
    name: 'emulator.closeTab',
    permission: 'workspace',
    share: 'not-shared',
    params: CloseEmulatorTabParams,
    handler: async (params, { runtime }) => runtime.emulatorCloseTab(params)
  }),
  defineMethod({
    name: 'emulator.shutdown',
    permission: 'workspace',
    share: 'not-shared',
    params: ShutdownParams,
    handler: async (params, context) =>
      context.runtime.emulatorShutdown(
        {
          ...params,
          closeTab: params.closeTab && emulatorViewerOf(context).showsHostWindow
        },
        emulatorViewerOf(context),
        context.windowKey ? { callerWindowKey: context.windowKey } : undefined
      )
  }),
  defineMethod({
    name: 'emulator.listSimulators',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorListSimulatorsParams,
    handler: async (params, { runtime }) => runtime.emulatorListSimulators(params)
  }),
  defineMethod({
    name: 'emulator.availability',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorAvailabilityParams,
    handler: async (params, { runtime }) => runtime.emulatorAvailability(params)
  }),
  defineMethod({
    name: 'emulator.listDevices',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorListDevicesParams,
    handler: async (params, context) => {
      const local = await context.runtime.emulatorListDevices(params)
      const scope = context.callerScope?.kind
      return !params.includeShared || scope === 'bot-share' || scope === 'mobile'
        ? local
        : [...local, ...sharedAndroidDevices.list()]
    }
  }),
  defineMethod({
    name: 'emulator.addFile',
    permission: 'workspace',
    share: 'not-shared',
    params: AddFileParams,
    handler: async (params, { runtime }) => runtime.emulatorAddFile(params)
  }),
  defineMethod({
    name: 'emulator.install',
    permission: 'workspace',
    share: 'not-shared',
    params: InstallParams,
    handler: async (params, { runtime }) => runtime.emulatorInstall(params)
  }),
  defineMethod({
    name: 'emulator.launch',
    permission: 'workspace',
    share: 'not-shared',
    params: LaunchParams,
    handler: async (params, { runtime }) => runtime.emulatorLaunch(params)
  }),
  defineMethod({
    name: 'emulator.permissions',
    permission: 'workspace',
    share: 'not-shared',
    params: PermissionsParams,
    handler: async (params, { runtime }) => runtime.emulatorPermissions(params)
  }),
  defineMethod({
    name: 'emulator.ax',
    permission: 'workspace',
    share: 'not-shared',
    params: AxParams,
    handler: async (params, { runtime }) => runtime.emulatorAx(params)
  }),
  defineMethod({
    name: 'emulator.logcat',
    permission: 'workspace',
    share: 'not-shared',
    params: LogcatParams,
    handler: async (params, { runtime }) => runtime.emulatorLogcat(params)
  }),
  defineMethod({
    name: 'emulator.openUrl',
    permission: 'workspace',
    share: 'not-shared',
    params: OpenUrlParams,
    handler: async (params, { runtime }) => runtime.emulatorOpenUrl(params)
  }),
  defineMethod({
    name: 'emulator.screenshot',
    permission: 'workspace',
    share: 'not-shared',
    params: ScreenshotParams,
    handler: async (params, { runtime }) => runtime.emulatorScreenshot(params)
  }),
  defineMethod({
    name: 'emulator.readCapture',
    permission: 'workspace',
    share: 'not-shared',
    params: ReadCaptureParams,
    handler: async (params, { runtime }) => runtime.emulatorReadCapture(params)
  }),
  defineMethod({
    name: 'emulator.unregisterActive',
    permission: 'workspace',
    share: 'not-shared',
    params: EmulatorUnregisterActiveParams,
    handler: async (params, { runtime }) => runtime.emulatorUnregisterActive(params)
  })
]
