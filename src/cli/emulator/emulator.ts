import type { CommandHandler } from '../dispatch/dispatch'
import { assertNormalizedCoordinate, parseEmulatorGesturePoints } from './emulator-gesture-args'
import { formatLogcat } from './emulator-logcat-format'
import { parseEmulatorPermissionRequest } from './emulator-permissions-args'
import { printResult } from '../output/command-result-output'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredFiniteNumber,
  getRequiredStringFlag
} from '../arguments/flags'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { RuntimeClientError } from '../runtime/connection/types'
import { EMULATOR_ATTACH_RPC_TIMEOUT_MS } from '../../shared/emulator/emulator-attach-timeouts'
import {
  normalizeEmulatorKeyName,
  unknownEmulatorKeyMessage
} from '../../shared/emulator/emulator-key-name'

type EmulatorAttachResult = {
  info?: {
    deviceUdid?: string
    streamUrl?: string
  }
  deviceUdid?: string
  streamUrl?: string
}

type EmulatorKillResult = {
  deviceUdid?: string
}

type EmulatorShutdownResult = EmulatorKillResult

type EmulatorDeviceRow = {
  backend?: 'ios' | 'android'
  id?: string
  name?: string
  state?: string
}

function formatEmulatorDevices(value: unknown): string {
  const devices = Array.isArray(value) ? (value as EmulatorDeviceRow[]) : []
  if (devices.length === 0) {
    return 'No emulator devices found.'
  }
  return devices
    .map((device) => {
      const platform = device.backend === 'android' ? 'Android' : 'iOS'
      return `${platform.padEnd(8)} ${(device.state ?? '').padEnd(9)} ${device.name ?? ''}  (${device.id ?? ''})`
    })
    .join('\n')
}

export const EMULATOR_HANDLERS: Record<string, CommandHandler> = {
  'emulator list': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.list', { worktree: target.worktree })
    printResult(res, json, (v) => JSON.stringify(v, null, 2))
  },
  'emulator devices': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.listDevices', { worktree: target.worktree })
    printResult(res, json, formatEmulatorDevices)
  },
  'emulator attach': async ({ flags, client, cwd, json }) => {
    const { device, worktree } = await getEmulatorCommandTarget(flags, cwd, client)
    const focus = flags.get('focus') === true
    // Cold boots and wedged-simulator recovery can exceed the normal RPC timeout.
    const res = await client.call(
      'emulator.attach',
      { device, worktree, focus },
      { timeoutMs: EMULATOR_ATTACH_RPC_TIMEOUT_MS }
    )
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorAttachResult
      const info = result.info ?? result
      const udid = info?.deviceUdid || device || 'default emulator'
      const stream = info?.streamUrl
      return `Attached to ${udid}${stream ? ` (preview: ${stream})` : ''}`
    })
  },
  'emulator tap': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    assertNormalizedCoordinate(x, 'x')
    assertNormalizedCoordinate(y, 'y')
    const res = await client.call('emulator.tap', {
      x,
      y,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Tapped (${x}, ${y})`)
  },
  'emulator type': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const text = getRequiredStringFlag(flags, 'text')
    const res = await client.call('emulator.type', {
      text,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => 'Typed text')
  },
  'emulator key': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const rawKey = getRequiredStringFlag(flags, 'key')
    const key = normalizeEmulatorKeyName(rawKey)
    if (!key) {
      throw new RuntimeClientError('invalid_argument', unknownEmulatorKeyMessage(rawKey))
    }
    const res = await client.call('emulator.key', {
      key,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Pressed ${key}`)
  },
  'emulator gesture': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const points = parseEmulatorGesturePoints(getRequiredStringFlag(flags, 'points'))
    const res = await client.call('emulator.gesture', {
      points,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Sent gesture with ${points.length} points`)
  },
  'emulator button': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const name = getRequiredStringFlag(flags, 'name')
    const res = await client.call('emulator.button', {
      name,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Pressed ${name}`)
  },
  'emulator rotate': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const orientation = getRequiredStringFlag(flags, 'orientation')
    const res = await client.call('emulator.rotate', {
      orientation,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Rotated ${orientation}`)
  },
  'emulator exec': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const command = getRequiredStringFlag(flags, 'command')
    const res = await client.call('emulator.exec', {
      command,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r: unknown) => (typeof r === 'string' ? r : JSON.stringify(r, null, 2)))
  },
  'emulator kill': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.kill', {
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorKillResult
      return `Killed ${result.deviceUdid || target.device || 'emulator'}`
    })
  },
  'emulator shutdown': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.shutdown', {
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorShutdownResult
      return `Shut down ${result.deviceUdid || target.device || 'emulator'}`
    })
  },
  'emulator install': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const apkPath = resolveRepoPathArgument(
      getRequiredStringFlag(flags, 'path'),
      cwd,
      client.isRemote,
      'Remote emulator install'
    )
    const res = await client.call('emulator.install', {
      path: apkPath,
      reinstall: flags.get('reinstall') === true,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Installed ${apkPath}`)
  },
  'emulator launch': async ({ flags, client, cwd, json }) => {
    const packageName = getRequiredStringFlag(flags, 'package')
    // A blank --activity must fail: dropped, it launches the app's default activity instead.
    const activity = getPresentNonBlankStringFlag(flags, 'activity')
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.launch', {
      package: packageName,
      activity,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () => `Launched ${packageName}`)
  },
  'emulator permissions': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const request = parseEmulatorPermissionRequest(flags)
    const res = await client.call('emulator.permissions', {
      op: request.op,
      package: request.packageName,
      permission: request.permission,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, () =>
      request.op === 'reset' ? 'Reset runtime permissions' : `${request.op} ${request.packageName}`
    )
  },
  'emulator ax': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.ax', {
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, (r) => JSON.stringify(r, null, 2))
  },
  'emulator logcat': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.logcat', {
      lines: getOptionalPositiveIntegerFlag(flags, 'lines'),
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(res, json, formatLogcat)
  }
}
