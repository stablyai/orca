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
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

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
  defineMethod({
    name: 'emulator.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ListParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.list']> =>
      runtime.emulatorList(params)
  }),
  defineMethod({
    name: 'emulator.attach',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AttachParams,
    handler: async (params, context): Promise<RpcResultByMethod['emulator.attach']> =>
      context.runtime.emulatorAttach(params, emulatorViewerOf(context))
  }),
  defineMethod({
    name: 'emulator.tap',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TapParams,
    handler: async (params, { runtime }) => runtime.emulatorTap(params)
  }),
  defineMethod({
    name: 'emulator.gesture',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GestureParams,
    handler: async (params, { runtime }) => runtime.emulatorGesture(params)
  }),
  defineMethod({
    name: 'emulator.type',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TypeParams,
    handler: async (params, { runtime }) => runtime.emulatorType(params)
  }),
  defineMethod({
    name: 'emulator.key',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: KeyParams,
    handler: async (params, { runtime }) => runtime.emulatorKey(params)
  }),
  defineMethod({
    name: 'emulator.button',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ButtonParams,
    handler: async (params, { runtime }) => runtime.emulatorButton(params)
  }),
  defineMethod({
    name: 'emulator.syncKeyboardLayout',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeParam,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['emulator.syncKeyboardLayout']> =>
      runtime.emulatorSyncKeyboardLayout(params)
  }),
  defineMethod({
    name: 'emulator.checkInput',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeParam,
    handler: async (params, { runtime }) => runtime.emulatorCheckInput(params)
  }),
  defineMethod({
    name: 'emulator.repairInput',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorRepairInputParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.repairInput']> =>
      runtime.emulatorRepairInput(params)
  }),
  defineMethod({
    name: 'emulator.keyboard',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorKeyboardParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.keyboard']> =>
      runtime.emulatorKeyboard(params)
  }),
  defineMethod({
    name: 'emulator.rotate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RotateParams,
    handler: async (params, { runtime }) => runtime.emulatorRotate(params)
  }),
  defineMethod({
    name: 'emulator.exec',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ExecParams,
    handler: async (params, { runtime }) => runtime.emulatorExec(params)
  }),
  defineMethod({
    name: 'emulator.kill',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.listTabs']> =>
      runtime.emulatorListTabs(params)
  }),
  defineMethod({
    name: 'emulator.closeTab',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CloseEmulatorTabParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.closeTab']> =>
      runtime.emulatorCloseTab(params)
  }),
  defineMethod({
    name: 'emulator.shutdown',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ShutdownParams,
    handler: async (params, context): Promise<RpcResultByMethod['emulator.shutdown']> =>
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
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorListSimulatorsParams,
    handler: async (params, { runtime }) => runtime.emulatorListSimulators(params)
  }),
  defineMethod({
    name: 'emulator.availability',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorAvailabilityParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.availability']> =>
      runtime.emulatorAvailability(params)
  }),
  defineMethod({
    name: 'emulator.listDevices',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorListDevicesParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.listDevices']> =>
      runtime.emulatorListDevices(params)
  }),
  defineMethod({
    name: 'emulator.addFile',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddFileParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.addFile']> =>
      runtime.emulatorAddFile(params)
  }),
  defineMethod({
    name: 'emulator.install',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: InstallParams,
    handler: async (params, { runtime }) => runtime.emulatorInstall(params)
  }),
  defineMethod({
    name: 'emulator.launch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: LaunchParams,
    handler: async (params, { runtime }) => runtime.emulatorLaunch(params)
  }),
  defineMethod({
    name: 'emulator.permissions',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PermissionsParams,
    handler: async (params, { runtime }) => runtime.emulatorPermissions(params)
  }),
  defineMethod({
    name: 'emulator.ax',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AxParams,
    handler: async (params, { runtime }) => runtime.emulatorAx(params)
  }),
  defineMethod({
    name: 'emulator.logcat',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: LogcatParams,
    handler: async (params, { runtime }) => runtime.emulatorLogcat(params)
  }),
  defineMethod({
    name: 'emulator.openUrl',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OpenUrlParams,
    handler: async (params, { runtime }) => runtime.emulatorOpenUrl(params)
  }),
  defineMethod({
    name: 'emulator.screenshot',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ScreenshotParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.screenshot']> =>
      runtime.emulatorScreenshot(params)
  }),
  defineMethod({
    name: 'emulator.readCapture',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ReadCaptureParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['emulator.readCapture']> =>
      runtime.emulatorReadCapture(params)
  }),
  defineMethod({
    name: 'emulator.unregisterActive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: EmulatorUnregisterActiveParams,
    handler: async (params, { runtime }) => runtime.emulatorUnregisterActive(params)
  })
]
