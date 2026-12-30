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
  expect(await probe()).toEqual(result)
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

function useTempHome(temp: string) {
  vi.stubEnv('TMPDIR', temp)
  vi.stubEnv('TEMP', temp)
  vi.stubEnv('TMP', temp)
}

it('refuses a temporary root linked into the external Gemini directory before launch', async () => {
  const external = join(dir, '.gemini')
  const temp = join(dir, 'temp')
  await mkdir(external)
  await symlink(external, temp, 'junction')
  useTempHome(temp)
  runner.mockResolvedValue(output('1.5.15'))
  // Bun caches os.homedir(), so the stubbed HOME alone does not reach the probe reliably.
  expect(await probeAgyIsolationCapability({ command, userHome: dir })).toEqual({
    status: 'probe-failed'
  })
  expect(runner).not.toHaveBeenCalled()
})
