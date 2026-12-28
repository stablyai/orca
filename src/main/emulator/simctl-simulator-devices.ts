import { execFile } from 'node:child_process'
import type { ExecFileException } from 'node:child_process'
import { platform } from 'node:os'
import {
  hasSimulatorBootCommand,
  runSimulatorBootCommand,
  SimulatorBootCommandError
} from './simulator-boot-command'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { execServeSimCommand, type ServeSimExecutable } from './serve-sim-execution'

export type SimulatorDevice = {
  name: string
  udid: string
  state: string
  runtime: string
  isAvailable?: boolean
  lastUsedAt?: string
  availabilityError?: string
}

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

/** Pick the best simulator match, preferring available and booted devices over stale runtimes. */
export function selectSimulatorDevice(
  devices: readonly SimulatorDevice[],
  deviceOrName: string
): SimulatorDevice | undefined {
  const byUdid = devices.find((device) => device.udid === deviceOrName)
  if (byUdid) {
    return byUdid
  }
  const needle = deviceOrName.toLowerCase()
  // An exact name wins so `iPhone 17` cannot resolve to an earlier `iPhone 17e`.
  const exact = devices.filter((device) => device.name.toLowerCase() === needle)
  const candidates =
    exact.length > 0
      ? exact
      : devices.filter((device) => device.name.toLowerCase().includes(needle))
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
      if (typeof device === 'string' && device.toLowerCase().includes(deviceOrName.toLowerCase())) {
        return device
      }
    }
  } catch {}
  return deviceOrName
}

// Covers the command and the wait after it, so an overlapping attach gets the same result.
const bootCommandsInFlight = new Map<string, Promise<void>>()

/** `onBootStarted` runs only when this call's boot (`simctl boot`, or the user's command) starts it, even if the call then fails. */
export async function ensureSimulatorBooted(
  udid: string,
  onBootStarted: () => void = () => {}
): Promise<void> {
  if (platform() !== 'darwin') {
    throw new EmulatorError('emulator_not_macos', emulatorFailureText('requiresMacosXcode'))
  }
  const overlapping = bootCommandsInFlight.get(udid)
  const devices = await listSimulatorDevices()
  // Checked before the state: the command may have booted the simulator and still fail.
  const inFlight = bootCommandsInFlight.get(udid) ?? overlapping
  if (inFlight) {
    return inFlight
  }
  const device = devices.find((candidate) => candidate.udid === udid)
  if (!device) {
    throw new EmulatorError(
      'emulator_device_not_found',
      emulatorFailureText('simulatorNotFound', { udid })
    )
  }
  if (device.state === 'Booted') {
    return
  }

  if (!hasSimulatorBootCommand()) {
    await new Promise<void>((resolve) => {
      execFile('xcrun', ['simctl', 'boot', udid], { timeout: 45_000 }, (error) => {
        // Boot can already be in progress or finished; the poll below is the source of truth.
        if (!error) {
          onBootStarted()
        }
        resolve()
      })
    })
    await waitUntilBooted(udid)
    return
  }
  if (device.state !== 'Booting') {
    const boot = bootWithUserCommand(udid, onBootStarted).finally(() =>
      bootCommandsInFlight.delete(udid)
    )
    bootCommandsInFlight.set(udid, boot)
    return boot
  }
  if (!(await waitUntilBooted(udid))) {
    // Going on would let serve-sim boot the device itself, bypassing the user's command.
    throw new EmulatorError('emulator_helper_failed', emulatorFailureText('simulatorBootTimeout'))
  }
}

async function bootWithUserCommand(udid: string, onBootStarted: () => void): Promise<void> {
  try {
    await runSimulatorBootCommand(udid)
  } catch (error) {
    // A wrapper can boot the simulator and then fail or time out in a later step.
    if (await isBootingOrBooted(udid)) {
      onBootStarted()
    }
    throw error
  }
  // Exit 0 alone proves nothing: claiming a simulator the user boots later would power it off.
  if (!(await waitUntilBooted(udid, onBootStarted))) {
    throw new SimulatorBootCommandError('the simulator did not finish booting')
  }
}

async function waitUntilBooted(udid: string, onBootSeen: () => void = () => {}): Promise<boolean> {
  const deadline = Date.now() + 22_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700))
    try {
      const fresh = await listSimulatorDevices()
      const state = fresh.find((candidate) => candidate.udid === udid)?.state
      if (state === 'Booting' || state === 'Booted') {
        onBootSeen()
      }
      if (state === 'Booted') {
        return true
      }
    } catch {
      // Ignore transient simctl failures while CoreSimulator is booting.
    }
  }
  return false
}

async function isBootingOrBooted(udid: string): Promise<boolean> {
  const devices = await listSimulatorDevices().catch(() => [])
  return devices.some(
    (device) => device.udid === udid && (device.state === 'Booting' || device.state === 'Booted')
  )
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
