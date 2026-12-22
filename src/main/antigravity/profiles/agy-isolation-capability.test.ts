import { runProcess } from '@orca/process-host'
import {
  mkdir,
  mkdtemp,
  symlink,
  open,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as binary from './agy-isolation-binary'
import { probeAgyIsolationCapability } from './agy-isolation-capability'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const help = 'Usage: agy acp [flags]\n  --app-data-dir path\n  --gemini-dir path\n'
const output = (stdout: string, stderr = '') => ({
  stdout,
  stderr,
  code: 0,
  signal: null,
  timedOut: false
})
let dir: string
let command: string
const runner = vi.mocked(runProcess)

async function writeBinary(file: string) {
  const handle = await open(process.execPath, 'r')
  try {
    const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0)
    await writeFile(file, buffer, { mode: 0o700 })
  } finally {
    await handle.close()
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agy-bin-'))
  command = join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy')
  await writeBinary(command)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  runner.mockReset()
  await rm(dir, { recursive: true, force: true })
})

it('accepts stderr ACP help in a disposable private home and invalidates on same-size replacement', async () => {
  let version = '1.5.16'
  const homes = new Set<string>()
  runner.mockImplementation(async ({ args, cwd, env }) => {
    if (
      !cwd ||
      env?.HOME !== cwd ||
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== '1' ||
      env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true'
    ) {
      throw new Error('unsafe probe')
    }
    if (process.platform !== 'win32' && ((await stat(cwd)).mode & 0o777) !== 0o700) {
      throw new Error('exposed directory')
    }
    homes.add(cwd)
    if (
      args?.join('|') ===
      ['--gemini_dir', cwd, '--app_data_dir', 'probe-app-data', '--version'].join('|')
    ) {
      return output(version)
    }
    if (
      args?.join('|') ===
      ['acp', '--gemini-dir', cwd, '--app-data-dir', 'probe-app-data', '--help'].join('|')
    ) {
      return output('', help)
    }
    const target = args?.[2]
    if (
      target &&
      args?.join('|') ===
        ['acp', '--gemini-dir', target, '--app-data-dir', 'probe-app-data'].join('|')
    ) {
      await mkdir(join(target, 'probe-app-data', 'log'), { recursive: true })
      return output('')
    }
    throw new Error('unexpected arguments')
  })
  const probe = () => probeAgyIsolationCapability({ command: 'agy', pathEnv: dir })
  const result = await probe()
  expect(result).toEqual({
    status: 'supported',
    binaryPath: await realpath(command),
    version: '1.5.16',
    supportsUnified: false
  })
  version = '1.5.30'
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 120_000)
  try {
    expect(await probe()).toEqual(result)
  } finally {
    clock.mockRestore()
  }
  const next = join(dir, 'replacement')
  await writeBinary(next)
  await rename(next, command)
  expect(await probe()).toMatchObject({
    status: 'supported',
    version: '1.5.30',
    supportsUnified: true
  })
  expect(homes.size).toBe(2)
  for (const path of homes) {
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each([
  ['1.5.15', help, 'unsupported-version'],
  ['1.5.16-rc.1', help, 'unsupported-version'],
  ['1.6.1', '--gemini-dir\n--app-data-dir-extra', 'unsupported-flag'],
  ['1.6.1', '--app-data-dir', 'unsupported-flag'],
  ['1.6.1\n1.6.2', help, 'probe-failed'],
  ['1.6.1', `${help}agy 1.5.22`, 'probe-failed']
])('rejects incompatible output %s / %s', async (version, flags, status) => {
  runner.mockResolvedValueOnce(output(version)).mockResolvedValueOnce(output('', flags))
  expect(await probeAgyIsolationCapability({ command })).toMatchObject({ status })
})

it('refuses wrappers even when they can print valid help and version', async () => {
  await writeFile(command, '#!/bin/sh\nexec agy --version\n')
  runner.mockResolvedValueOnce(output('1.6.1')).mockResolvedValueOnce(output('', help))
  expect(await probeAgyIsolationCapability({ command })).toEqual({ status: 'unsupported-wrapper' })
})

it.each(['aborted', 'timeout'])('discards a %s probe and removes its directory', async (status) => {
  const controller = new AbortController()
  let home = ''
  runner.mockImplementationOnce(async ({ cwd }) => {
    home = cwd!
    if (status === 'aborted') {
      controller.abort()
    }
    return { ...output('1.6.1'), timedOut: status === 'timeout' }
  })
  expect(await probeAgyIsolationCapability({ command, signal: controller.signal })).toEqual({
    status
  })
  expect(home).not.toBe('')
  await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' })
  runner.mockResolvedValueOnce(output('1.5.15'))
  expect(await probeAgyIsolationCapability({ command })).toMatchObject({
    status: 'unsupported-version'
  })
})

it.each([false, true])('rejects dropped ACP flags with version logs present: %s', async (logs) => {
  runner.mockImplementation(async ({ args, cwd }) => {
    if (args?.includes('--version')) {
      if (logs) {
        await mkdir(join(args[1]!, 'probe-app-data', 'log'), { recursive: true })
      }
      return output('1.6.1')
    }
    if (args?.includes('--help')) {
      return output('', help)
    }
    await mkdir(join(cwd!, '.gemini', 'antigravity-cli', 'log'), { recursive: true })
    return output('')
  })
  expect(await probeAgyIsolationCapability({ command })).toEqual({ status: 'unsupported-flag' })
})

function useTempHome(temp: string) {
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
  vi.stubEnv('TMPDIR', temp)
  vi.stubEnv('TEMP', temp)
  vi.stubEnv('TMP', temp)
}

it('allows a private probe beside the external Gemini directory when HOME is the temp root', async () => {
  await mkdir(join(dir, '.gemini'))
  useTempHome(dir)
  emulateRuntime(() => '1.6.1')
  expect(await probeAgyIsolationCapability({ command })).toMatchObject({ status: 'supported' })
})

it('refuses a temporary root linked into the external Gemini directory before launch', async () => {
  const external = join(dir, '.gemini')
  const temp = join(dir, 'temp')
  await mkdir(external)
  await symlink(external, temp, 'junction')
  useTempHome(temp)
  runner.mockResolvedValue(output('1.5.15'))
  expect(await probeAgyIsolationCapability({ command })).toEqual({ status: 'probe-failed' })
  expect(runner).not.toHaveBeenCalled()
})

it('shares a cold probe and lets one waiter leave without cancelling the other', async () => {
  const controller = new AbortController()
  const probeRunning = Promise.withResolvers<void>()
  const releaseProbe = Promise.withResolvers<void>()
  const waiterJoined = Promise.withResolvers<void>()
  const addEventListener = controller.signal.addEventListener.bind(controller.signal)
  vi.spyOn(controller.signal, 'addEventListener').mockImplementation((...args) => {
    addEventListener(...args)
    if (args[0] === 'abort') {
      waiterJoined.resolve()
    }
  })
  const homes = new Set<string>()
  runner.mockImplementation(async ({ args, cwd, signal }) => {
    homes.add(cwd!)
    if (args?.includes('--version')) {
      return output('1.6.1')
    }
    if (args?.includes('--help')) {
      return output('', help)
    }
    probeRunning.resolve()
    await releaseProbe.promise
    signal?.throwIfAborted()
    await mkdir(join(args![2]!, 'probe-app-data', 'log'), { recursive: true })
    return output('')
  })
  const supported = probeAgyIsolationCapability({ command })
  await probeRunning.promise
  const aborted = probeAgyIsolationCapability({ command, signal: controller.signal })
  await waiterJoined.promise
  controller.abort()
  releaseProbe.resolve()
  const results = await Promise.all([aborted, supported])
  expect(results).toMatchObject([{ status: 'aborted' }, { status: 'supported' }])
  expect(homes.size).toBe(1)
  expect(runner).toHaveBeenCalledTimes(3)
})

function emulateRuntime(version: () => string, appDir = 'probe-app-data') {
  runner.mockImplementation(async ({ args }) => {
    if (args?.includes('--version')) {
      return output(version())
    }
    if (args?.includes('--help')) {
      return output('', help)
    }
    await mkdir(join(args![2]!, appDir, 'log'), { recursive: true })
    return output('')
  })
}

it.each(['v1.6.1', 'agy V1.6.1'])('normalizes the CLI version %s', async (version) => {
  emulateRuntime(() => version)
  expect(await probeAgyIsolationCapability({ command })).toMatchObject({
    status: 'supported',
    version: '1.6.1'
  })
})

it('shares the probe while the first caller rechecks executable identity', async () => {
  let version = '1.6.1'
  emulateRuntime(() => version)
  const resolve = binary.resolveAgyBinary
  let concurrent
  const resolver = vi
    .spyOn(binary, 'resolveAgyBinary')
    .mockImplementationOnce(resolve)
    .mockImplementationOnce(async (...args) => {
      version = '1.5.15'
      concurrent = await probeAgyIsolationCapability({ command })
      return resolve(...args)
    })
  try {
    const first = await probeAgyIsolationCapability({ command })
    expect(first).toMatchObject({ status: 'supported', version: '1.6.1' })
    expect(concurrent).toEqual(first)
  } finally {
    resolver.mockRestore()
  }
})

it('rejects ACP honoring only the Gemini directory', async () => {
  emulateRuntime(() => '1.6.1', 'antigravity-cli')
  expect(await probeAgyIsolationCapability({ command })).toEqual({ status: 'unsupported-flag' })
})

it.each([
  'shims dir',
  'volta bin',
  'named shim manager',
  'pnpm shim sidecar',
  'windows shim sidecar'
])('immediately rechecks a %s', async (kind) => {
  const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy'
  if (kind === 'shims dir') {
    await mkdir(join(dir, 'shims'))
    command = join(dir, 'shims', exeName)
    await writeBinary(command)
  } else if (kind === 'volta bin') {
    await mkdir(join(dir, '.volta', 'bin'), { recursive: true })
    command = join(dir, '.volta', 'bin', exeName)
    await writeBinary(command)
  } else if (kind === 'named shim manager') {
    command = join(dir, process.platform === 'win32' ? 'volta-shim.exe' : 'volta-shim')
    await writeBinary(command)
  } else if (kind === 'pnpm shim sidecar') {
    await writeFile(join(dir, '.pnpm-shim-v1-agy-target'), '/opt/real/agy\n')
  } else {
    command = join(dir, 'agy.exe')
    await writeBinary(command)
    await writeFile(join(dir, 'agy.shim'), 'path = "C:\\\\agy.exe"\n')
  }
  expect((await binary.resolveAgyBinary(command, process.env.PATH ?? ''))?.cacheable).toBe(false)
  vi.useFakeTimers({ toFake: ['performance'] })
  try {
    let version = '1.6.1'
    emulateRuntime(() => version)
    const probe = () => probeAgyIsolationCapability({ command })
    expect(await probe()).toMatchObject({ status: 'supported' })
    version = '1.5.15'
    expect(await probe()).toEqual({ status: 'unsupported-version', version })
  } finally {
    vi.useRealTimers()
  }
})

it('keeps earlier successes at capacity and evicts only the oldest entry on overflow', async () => {
  vi.resetModules()
  const { probeAgyIsolationCapability: probe } = await import('./agy-isolation-capability')
  let version = '1.6.1'
  emulateRuntime(() => version)
  for (let i = 0; i < 31; i++) {
    const path = join(dir, `agy-${i}.exe`)
    await writeBinary(path)
    expect(await probe({ command: path })).toMatchObject({ status: 'supported' })
  }
  expect(await Promise.all([probe({ command }), probe({ command })])).toMatchObject([
    { status: 'supported' },
    { status: 'supported' }
  ])
  version = '1.5.15'
  expect(await probe({ command: join(dir, 'agy-0.exe') })).toMatchObject({ status: 'supported' })
  version = '1.6.1'
  const overflow = join(dir, 'agy-32.exe')
  await writeBinary(overflow)
  expect(await probe({ command: overflow })).toMatchObject({ status: 'supported' })
  version = '1.5.15'
  expect(await probe({ command: join(dir, 'agy-0.exe') })).toEqual({
    status: 'unsupported-version',
    version: '1.5.15'
  })
  expect(await probe({ command: join(dir, 'agy-1.exe') })).toMatchObject({
    status: 'supported',
    version: '1.6.1'
  })
})
