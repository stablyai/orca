import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { androidGpuLaunches } from './android-gpu-launch'

const HOST_THEN_OWN = ['host', undefined]
const OWN = [undefined]
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-avd-'))
  for (const name of ['AVD_HOME', 'PREFS_ROOT', 'SDK_HOME', 'EMULATOR_HOME', 'USER_HOME']) {
    vi.stubEnv(`ANDROID_${name}`, '')
  }
  vi.stubEnv('TEST_TMPDIR', '')
  vi.stubEnv('USER_HOME', '')
  vi.stubEnv('HOME', join(dir, 'home'))
  vi.stubEnv('USERPROFILE', join(dir, 'home'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

async function writeAvd(root: string, config: string, entry?: string): Promise<void> {
  const content = join(dir, root, 'content.avd')
  await mkdir(content, { recursive: true })
  await writeFile(join(dir, root, 'Pixel.ini'), entry ?? `path=${content}\n`)
  await writeFile(join(content, 'config.ini'), config)
}

it('replaces only a renderer the AVD config leaves open', async () => {
  vi.stubEnv('ANDROID_AVD_HOME', join(dir, 'avd'))
  const launches = async (config: string) => {
    await writeAvd('avd', config)
    return androidGpuLaunches('Pixel', undefined, 'darwin')
  }
  expect(await launches('hw.gpu.enabled=no\nhw.gpu.mode=auto\n')).toEqual(HOST_THEN_OWN)
  expect(await launches('hw.gpu.enabled = yes\r\nhw.gpu.mode = auto\r\n')).toEqual(HOST_THEN_OWN)
  expect(await launches('hw.lcd.density=420\n')).toEqual(HOST_THEN_OWN)
  expect(await launches('hw.gpu.mode=swiftshader_indirect\n')).toEqual(OWN)
  expect(await launches('hw.gpu.mode = host\r\n')).toEqual(OWN)
  expect(await launches('hw.gpu.mode=auto\nhw.gpu.mode=software\n')).toEqual(OWN)
  expect(await androidGpuLaunches('Unknown', undefined, 'darwin')).toEqual(OWN)
})

it('reads the AVD the emulator would start when several share a name', async () => {
  await writeAvd('user/avd', 'hw.gpu.mode=host\n')
  vi.stubEnv('ANDROID_USER_HOME', join(dir, 'user'))
  await writeAvd('emulator/avd', 'hw.gpu.mode=auto\n')
  vi.stubEnv('ANDROID_EMULATOR_HOME', join(dir, 'emulator'))
  expect(await androidGpuLaunches('Pixel', 'auto', 'darwin')).toEqual(HOST_THEN_OWN)

  await writeAvd('home/.android/avd', 'hw.gpu.mode=host\n')
  expect(await androidGpuLaunches('Pixel', 'auto', 'darwin')).toEqual(OWN)

  await writeAvd(
    'prefs/.android/avd',
    'hw.gpu.mode = auto\n',
    'path = /gone\npath.rel = avd/content.avd\n'
  )
  vi.stubEnv('ANDROID_PREFS_ROOT', join(dir, 'prefs'))
  expect(await androidGpuLaunches('Pixel', 'auto', 'darwin')).toEqual(HOST_THEN_OWN)
})
