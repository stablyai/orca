import { ensureAdbOk } from './android-adb-result'
import { listConfirmedAdbDevices } from './android-device-inventory'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import type { AndroidReverseParams } from '../../../shared/rpc-contract/emulator/android-reverse-params'

export async function androidReversePort(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  params: AndroidReverseParams
) {
  const { device } = params
  const deviceRow = (await listConfirmedAdbDevices(runner, sdk))?.find(
    (row) => row.serial === device
  )
  if (deviceRow?.state !== 'device') {
    throw new Error(
      'Select an authorized Android device on its ADB host. Use the serial reported by emulator devices.'
    )
  }
  const run = async (args: string[]) =>
    ensureAdbOk(
      await runner(sdk.adb, ['-s', device, 'reverse', ...args], { timeoutMs: 10000 }),
      'ADB reverse'
    ).stdout
  const lines = (await run(['--list'])).trim().split(/\r?\n/)
  const mappings = lines.flatMap((line) => {
    const ports = /^\S+\s+tcp:(\d+)\s+tcp:(\d+)\s*$/.exec(line)
    return ports ? [{ devicePort: Number(ports[1]), hostPort: Number(ports[2]) }] : []
  })
  if (params.action === 'list') {
    return { mappings }
  }
  const existing = mappings.find((m) => m.devicePort === params.devicePort)
  if (params.action === 'remove') {
    if (existing) {
      await run(['--remove', `tcp:${params.devicePort}`])
    }
    return { changed: !!existing }
  }
  if (existing?.hostPort === params.hostPort) {
    return { changed: false }
  }
  await run(['--no-rebind', `tcp:${params.devicePort}`, `tcp:${params.hostPort}`])
  return { changed: true }
}
