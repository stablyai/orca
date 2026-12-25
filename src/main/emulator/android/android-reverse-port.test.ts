import { expect, it } from 'vitest'
import { AndroidReverseParams } from '../../../shared/rpc-contract/emulator/android-reverse-params'
import type { AndroidCommandRunner } from './android-command-runner'
import { androidReversePort } from './android-reverse-port'
it('leaves an existing mapping in place and scopes new non-rebinding mappings to the authorized serial', async () => {
  const calls: string[][] = []
  const runner: AndroidCommandRunner = async (_, args) => {
    calls.push([...args])
    const stdout =
      args[0] === 'devices'
        ? 'List of devices attached\nphone device\nother unauthorized'
        : args.includes('--list')
          ? 'UsbFfs tcp:8081 tcp:8081'
          : ''
    return { stdout, stderr: '', code: 0 }
  }
  const sdk = { adb: 'adb', sdkRoot: null, emulator: null }
  const request = { device: 'phone', action: 'add' as const, hostPort: 8081, devicePort: 8081 }
  await expect(androidReversePort(runner, sdk, request)).resolves.toEqual({ changed: false })
  await expect(androidReversePort(runner, sdk, { ...request, device: 'other' })).rejects.toThrow(
    'authorized'
  )
  await androidReversePort(runner, sdk, { ...request, devicePort: 8082 })
  expect(calls.filter((c) => c.includes('--no-rebind'))).toEqual([
    ['-s', 'phone', 'reverse', '--no-rebind', 'tcp:8082', 'tcp:8081']
  ])
  expect(AndroidReverseParams.safeParse({ ...request, devicePort: 65536 }).success).toBe(false)
  expect(
    AndroidReverseParams.safeParse({ device: 'phone', action: 'remove', devicePort: 0 }).success
  ).toBe(false)
})
