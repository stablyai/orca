import { expect, it } from 'vitest'
import type { AndroidCommandRunner } from './android-command-runner'
import { androidShake } from './android-shake'

it('restores the original acceleration after overlapping shakes', async () => {
  let acceleration = '1:9.7:0.5'
  const peaks: string[] = []
  const runner: AndroidCommandRunner = async (_binary, args) => {
    if (args.includes('set')) {
      acceleration = args.at(-1) ?? ''
      peaks.push(acceleration)
      return { stdout: 'OK\n', stderr: '', code: 0 }
    }
    return { stdout: `acceleration = ${acceleration}\nOK\n`, stderr: '', code: 0 }
  }
  const shake = () =>
    androidShake(runner, { sdkRoot: null, adb: 'adb', emulator: null }, 'emulator-5554', () =>
      Promise.resolve()
    )

  await Promise.all([shake(), shake()])

  expect(acceleration).toBe('1:9.7:0.5')
  expect(peaks.slice(0, 2)).toEqual(['30:9.7:0.5', '-30:9.7:0.5'])
})

it('restores the original acceleration after an earlier restore failed', async () => {
  let acceleration = '0:9.8:0.5'
  let failRestore = true
  const runner: AndroidCommandRunner = async (_binary, args) => {
    if (!args.includes('set')) {
      return { stdout: `acceleration = ${acceleration}\nOK\n`, stderr: '', code: 0 }
    }
    const value = args.at(-1) ?? ''
    if (failRestore && !value.startsWith('30:') && !value.startsWith('-30:')) {
      failRestore = false
      return { stdout: 'KO: console busy\n', stderr: '', code: 0 }
    }
    acceleration = value
    return { stdout: 'OK\n', stderr: '', code: 0 }
  }
  const shake = () =>
    androidShake(runner, { sdkRoot: null, adb: 'adb', emulator: null }, 'emulator-5556', () =>
      Promise.resolve()
    )

  await expect(shake()).rejects.toThrow('console busy')
  await shake()

  expect(acceleration).toBe('0:9.8:0.5')
})
