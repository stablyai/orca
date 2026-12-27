import { spawn } from 'node:child_process'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { EmulatorError } from '../emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { processExitDetail } from './process-exit-detail'
import { adbConnectionKey, bootCompletedArgs, isBootCompleted } from './adb-devices'
import { bootAvdArgs } from './avd-manager'
import { androidGpuLaunches } from './android-gpu-launch'
import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'
import {
  findRunningAvdSerial,
  listAvdNames,
  listConfirmedAdbDevices,
  listConfirmedAdbSerials,
  listRunningAdbDevices
} from './android-device-inventory'
import type {
  AndroidBootOwnership,
  AvdProcessState,
  RecordedAvdLaunch
} from './android-boot-ownership'
import { emulatorProbeError } from '../emulator-probe'

export type AndroidBootOptions = {
  gpu?: AndroidGpuMode
  bootTimeoutMs: number
  pollIntervalMs: number
  sleep: (ms: number) => Promise<void>
  /** Every emulator process started here, even one that later fails or outlasts the boot timeout. */
  ownership: Pick<AndroidBootOwnership, 'record' | 'isQuitting'>
}

type AvdLaunch = {
  // Non-null once the launch failed (spawn error, non-zero exit or signal): its last output lines.
  failureDetail: () => string | null
  state: () => AvdProcessState
  closeOutput: () => void
}

const OUTPUT_TAIL_BYTES = 4096
// adb lists a new emulator ~1.5 s after launch; an empty listing proves no other instance of the
// AVD is booting only after this many polls (~4 s).
const ADB_REGISTRATION_POLLS = 2

export async function bootAndroidDevice(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  deviceOrName: string,
  options: AndroidBootOptions
): Promise<string> {
  const running = await listRunningAdbDevices(runner, sdk)
  const named = running.find((device) => device.serial === deviceOrName)
  if (named && !named.isEmulator) {
    return deviceOrName
  }
  const existing = named?.serial ?? (await findRunningAvdSerial(runner, sdk, deviceOrName, running))
  if (existing) {
    await waitForRunningEmulatorBoot(runner, sdk, deviceOrName, existing, options)
    return existing
  }
  // Reject stale serials before launching an invalid AVD and waiting out the boot timeout.
  const avds = await listAvdNames(runner, sdk)
  if (!sdk.emulator || !avds.includes(deviceOrName)) {
    throw new EmulatorError(
      'emulator_device_not_found',
      emulatorFailureText('unknownDeviceOrAvd', { device: deviceOrName })
    )
  }
  const known = new Set(running.map(adbConnectionKey))
  const emulator = sdk.emulator
  const gpuLaunches = await androidGpuLaunches(deviceOrName, options.gpu)
  const launches = gpuLaunches.map((gpu) => () => {
    const launch = launchAvd(emulator, deviceOrName, gpu)
    return { ...launch, ...options.ownership.record(deviceOrName, launch.state) }
  })
  return waitForNewBootedSerial(runner, sdk, deviceOrName, known, launches, options)
}

// adb lists an emulator as ready before Android can start the scrcpy server.
async function waitForRunningEmulatorBoot(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  device: string,
  serial: string,
  options: AndroidBootOptions
): Promise<void> {
  const deadline = performance.now() + options.bootTimeoutMs
  do {
    const booted = await runner(sdk.adb, bootCompletedArgs(serial))
    if (isBootCompleted(booted.stdout)) {
      return
    }
    if (booted.code !== 0) {
      const serials = await listConfirmedAdbSerials(runner, sdk)
      if (serials && !serials.includes(serial)) {
        throw new EmulatorError(
          'emulator_device_not_found',
          emulatorFailureText('androidDeviceNotRunning', { device })
        )
      }
    }
    await options.sleep(options.pollIntervalMs)
  } while (performance.now() < deadline)
  throw bootTimeoutError(device)
}

function bootTimeoutError(avdName: string): EmulatorError {
  return new EmulatorError(
    'emulator_helper_failed',
    emulatorFailureText('avdBootTimeout', { avdName })
  )
}

// Unrefed hidden spawn: detached Windows emulators open consoles. Output is piped only for the
// boot wait; the emulator ignores SIGPIPE, so it keeps running after the pipes close.
function launchAvd(emulatorPath: string, avdName: string, gpu?: string): AvdLaunch {
  const child = spawn(emulatorPath, bootAvdArgs(avdName, { noWindow: true, gpu }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  const output = createOutputSink(OUTPUT_TAIL_BYTES, 'tail')
  let endReason: string | null = null
  let exited = false
  child.stdout?.on('data', output.write)
  child.stderr?.on('data', output.write)
  // Handle spawn errors here so the boot poll reports failure instead of crashing main.
  child.on('error', (error) => {
    emulatorProbeError('emulator.launch.fail', error, { avdName })
    endReason ??= error.message
  })
  // A clean exit may be a launcher handing off to qemu, so only a failed exit ends the wait early.
  child.on('exit', (code, signal) => {
    exited = true
    if (signal || code !== 0) {
      endReason ??= signal ? `signal ${signal}` : `exit code ${code}`
    }
  })
  child.unref()
  return {
    failureDetail: () =>
      endReason === null ? null : processExitDetail(output.text()) || endReason,
    state: () => (endReason !== null ? 'failed' : exited ? 'exited' : 'running'),
    closeOutput: () => {
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
  }
}

async function waitForNewBootedSerial(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  avdName: string,
  known: Set<string>,
  launches: readonly (() => AvdLaunch & RecordedAvdLaunch)[],
  options: AndroidBootOptions
): Promise<string> {
  const [startAvd, ...fallbacks] = launches
  let launch = startAvd()
  let launchedAtPoll = 0
  // Wall clock, so adb call time counts toward the timeout the CLI's attach timeout outlasts.
  const deadline = performance.now() + options.bootTimeoutMs
  try {
    for (let poll = 0; performance.now() < deadline; poll++) {
      // Read before polling so an instance that appeared as our launch ended is still seen.
      const failureDetail = launch.failureDetail()
      const devices = await listConfirmedAdbDevices(runner, sdk)
      const fresh = (devices ?? []).filter(
        (device) => device.isEmulator && !known.has(adbConnectionKey(device))
      )
      const serial = await findRunningAvdSerial(runner, sdk, avdName, fresh)
      const instance = fresh.find((device) => device.serial === serial)
      if (serial && instance) {
        launch.connectedAs(instance)
        const booted = await runner(sdk.adb, bootCompletedArgs(serial))
        if (isBootCompleted(booted.stdout)) {
          return serial
        }
      } else if (
        failureDetail !== null &&
        devices !== null &&
        poll - launchedAtPoll >= ADB_REGISTRATION_POLLS
      ) {
        // Our launch exits on the AVD lock when another instance is booting, so fail only when a
        // successful adb listing shows none.
        // Past the deadline or while quitting, a fallback would be left running unseen.
        const mayRelaunch = performance.now() < deadline && !options.ownership.isQuitting
        const fallback = mayRelaunch ? fallbacks.shift() : undefined
        if (!fallback) {
          throw new EmulatorError(
            'emulator_helper_failed',
            emulatorFailureText('avdExitedBeforeBoot', { avdName, detail: failureDetail })
          )
        }
        console.warn(
          `[emulator] AVD exited on the host GPU; using its own renderer: ${failureDetail}`
        )
        launch.closeOutput()
        launch = fallback()
        launchedAtPoll = poll
      }
      await options.sleep(options.pollIntervalMs)
    }
  } finally {
    launch.closeOutput()
  }
  throw bootTimeoutError(avdName)
}
