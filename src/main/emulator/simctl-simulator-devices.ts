import type { SimulatorDevice } from '#shared/emulator/emulator-device-contracts'
import { execFile } from 'node:child_process'
import type { ExecFileException } from 'node:child_process'
import { platform } from 'node:os'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '#shared/emulator/emulator-failure-copy'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { execServeSimCommand, type ServeSimExecutable } from './serve-sim-execution'

export type { SimulatorDevice }

type SimctlDevice = {
  name?: string
  udid?: string
  state?: string
  isAvailable?: boolean
  lastBootedAt?: string
  lastUsedAt?: string
  availabilityError?: string
}

type SimctlDeviceList = {
  devices?: Record<string, SimctlDevice[]>
}

const UDID_RE = /^[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}$/i

/** simctl prints UDIDs in uppercase; device names pass through unchanged. */
export function normalizeSimulatorUdid(value: string): string {
  return UDID_RE.test(value) ? value.toUpperCase() : value
}

function parseSimctlDevices(stdout: string): SimulatorDevice[] {
  const data = JSON.parse(stdout || '{}') as SimctlDeviceList
  const devices: SimulatorDevice[] = []
  for (const [runtime, runtimeDevices] of Object.entries(data.devices ?? {})) {
    for (const device of runtimeDevices) {
      if (!device.udid) {
        continue
      }
      devices.push({
        name: device.name ?? device.udid,
        udid: device.udid,
        state: device.state ?? 'unknown',
        runtime,
        isAvailable: device.isAvailable,
        lastUsedAt: device.lastUsedAt ?? device.lastBootedAt,
        availabilityError: device.availabilityError
      })
    }
  }
  return devices
}

export function mapSimctlError(
  error: Pick<ExecFileException, 'message' | 'code'>,
  stderr?: string | Buffer
): EmulatorError {
  const raw = `${error.message}\n${stderr?.toString() ?? ''}`
  const lower = raw.toLowerCase()
  if (
    error.code === 'ENOENT' ||
    (lower.includes('unable to find utility') && lower.includes('simctl')) ||
    lower.includes('not a developer tool')
  ) {
    // Translate raw xcrun setup errors into an actionable Xcode message.
    return new EmulatorError(
      'emulator_simctl_unavailable',
      emulatorFailureText('simulatorToolsUnavailable')
    )
  }
  return new EmulatorError('emulator_error', raw.trim() || 'xcrun simctl command failed.')
}

export async function listSimulatorDevices(): Promise<SimulatorDevice[]> {
  if (platform() !== 'darwin') {
    return []
  }
  return new Promise((resolve, reject) => {
    execFile(
      'xcrun',
      ['simctl', 'list', 'devices', '-j'],
      { timeout: 15_000 },
      (error, stdout, stderr) => {
        if (error) {
          reject(mapSimctlError(error, stderr))
          return
        }
        try {
          resolve(parseSimctlDevices(stdout))
        } catch (parseError) {
          reject(parseError)
        }
      }
    )
  })
}

function simulatorMatchRank(device: SimulatorDevice): number {
  const available = device.isAvailable !== false ? 4 : 0
  const state = device.state === 'Booted' ? 2 : device.state === 'Booting' ? 1 : 0
  return available + state
}

function matchesSimulatorName(name: string, searchWords: readonly string[]): boolean {
  if (searchWords.length === 0) {
    return true
  }
  const folded = foldSearchText(name)
  return searchWords.every((word) => includesComposedSearchText(folded, word))
}

/** Pick the best simulator match, preferring available and booted devices over stale runtimes. */
export function selectSimulatorDevice(
  devices: readonly SimulatorDevice[],
  deviceOrName: string
): SimulatorDevice | undefined {
  const byUdid = devices.find((device) => device.udid === deviceOrName)
  if (byUdid) {
    return byUdid
  }
  const needle = foldSearchText(deviceOrName.trim())
  // An exact name wins so `iPhone 17` cannot resolve to an earlier `iPhone 17e`.
  const exact =
    needle.length > 0 ? devices.filter((device) => foldSearchText(device.name) === needle) : []
  const searchWords = toSearchWords(deviceOrName)
  const candidates =
    exact.length > 0
      ? exact
      : devices.filter((device) => matchesSimulatorName(device.name, searchWords))
  let best: SimulatorDevice | undefined
  let bestRank = -1
  for (const candidate of candidates) {
    const rank = simulatorMatchRank(candidate)
    if (rank > bestRank) {
      best = candidate
      bestRank = rank
    }
  }
  return best
}

export async function resolveSimulatorUdid(
  deviceOrName: string,
  serveSimExecutable: ServeSimExecutable
): Promise<string> {
  if (UDID_RE.test(deviceOrName)) {
    return normalizeSimulatorUdid(deviceOrName)
  }
  try {
    const devices = await listSimulatorDevices()
    const match = selectSimulatorDevice(devices, deviceOrName)
    if (match) {
      return match.udid
    }
  } catch {
    // serve-sim --list resolves names in some paths; use it as a last fallback.
  }

  try {
    const raw = await execServeSimCommand(serveSimExecutable, ['--list', '-q'], {
      json: true,
      timeoutMs: 10_000
    })
    if (raw && typeof raw === 'object') {
      const device = (raw as { device?: unknown }).device
      if (typeof device === 'string' && matchesSimulatorName(device, toSearchWords(deviceOrName))) {
        return device
      }
    }
  } catch {}
  return deviceOrName
}

/** True only when this call's `simctl boot` actually starts the boot. */
export async function ensureSimulatorBooted(udid: string): Promise<boolean> {
  if (platform() !== 'darwin') {
    throw new EmulatorError('emulator_not_macos', emulatorFailureText('requiresMacosXcode'))
  }
  const devices = await listSimulatorDevices()
  const device = devices.find((candidate) => candidate.udid === udid)
  if (!device) {
    throw new EmulatorError(
      'emulator_device_not_found',
      emulatorFailureText('simulatorNotFound', { udid })
    )
  }
  if (device.state === 'Booted') {
    return false
  }

  const startedBoot = await new Promise<boolean>((resolve) => {
    execFile('xcrun', ['simctl', 'boot', udid], { timeout: 45_000 }, (error) => {
      // Boot can already be in progress or finished; the poll below is the source of truth.
      resolve(!error)
    })
  })

  const deadline = Date.now() + 22_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    try {
      const fresh = await listSimulatorDevices()
      if (fresh.find((candidate) => candidate.udid === udid)?.state === 'Booted') {
        return startedBoot
      }
    } catch {
      // Ignore transient simctl failures while CoreSimulator is booting.
    }
  }
  return startedBoot
}

export async function shutdownSimulatorDevice(udid: string): Promise<void> {
  if (platform() !== 'darwin') {
    throw new EmulatorError('emulator_not_macos', emulatorFailureText('requiresMacosXcode'))
  }

  await new Promise<void>((resolve, reject) => {
    execFile(
      'xcrun',
      ['simctl', 'shutdown', udid],
      { timeout: 30_000 },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve()
          return
        }
        // Match the actual shutdown state; execFile also echoes shutdown in the command text.
        const message = `${error.message}\n${stderr?.toString() ?? ''}`.toLowerCase()
        if (/\bcurrent state:\s*shutdown\b/.test(message)) {
          resolve()
          return
        }
        reject(mapSimctlError(error, stderr))
      }
    )
  })
}
