import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess, getRegistryKey } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  getRegistryKey: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('../../windows/windows-native-registry', () => ({
  WINDOWS_REG_SZ: 1,
  loadWindowsNativeRegistry: () => ({ HK: { CU: 1, LM: 2 }, getRegistryKey })
}))

import { syncWindowsGpuPreferenceRegistry } from './windows-gpu-preference-registry'

const EXE = 'C:\\Apps\\Orca.exe'
const KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences'
const realPlatform = process.platform
let userDataPath: string

/** Answers reg.exe: the value query, the key query, and every write. */
function answerReg(answers: { value: [number, string]; key?: number }): void {
  runProcess.mockImplementation(async ({ args }: { args: string[] }) => {
    if (args[0] !== 'query') {
      return { code: 0, stdout: '', stderr: '' }
    }
    const [code, stdout] = args.includes('/v') ? answers.value : [answers.key ?? 0, '']
    return { code, stdout, stderr: '' }
  })
}

function writes(): string[][] {
  return runProcess.mock.calls.map(([call]) => call.args).filter((args) => args[0] !== 'query')
}

function sync(): Promise<void> {
  return syncWindowsGpuPreferenceRegistry({
    preference: 'high-performance',
    exePath: EXE,
    userDataPath
  })
}

// Another program's malformed value makes the addon refuse the whole shared key.
describe('syncWindowsGpuPreferenceRegistry when the shared key cannot be read whole', () => {
  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    userDataPath = await mkdtemp(join(tmpdir(), 'orca-gpu-registry-'))
    getRegistryKey.mockImplementation(() => {
      throw new Error('Registry string value has a malformed odd byte length')
    })
  })

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
    vi.clearAllMocks()
    await rm(userDataPath, { recursive: true, force: true })
  })

  it("keeps the other flags of Orca's own entry", async () => {
    answerReg({
      value: [
        0,
        `\r\n${KEY.replace('HKCU', 'HKEY_CURRENT_USER')}\r\n    ${EXE}    REG_SZ    AutoHDREnable=2097;\r\n\r\n`
      ]
    })
    await sync()
    expect(writes()).toEqual([
      ['add', KEY, '/v', EXE, '/t', 'REG_SZ', '/d', 'AutoHDREnable=2097;GpuPreference=2;', '/f']
    ])
  })

  it('writes the choice when Orca has no entry yet', async () => {
    answerReg({ value: [1, ''], key: 0 })
    await sync()
    expect(writes()).toEqual([
      ['add', KEY, '/v', EXE, '/t', 'REG_SZ', '/d', 'GpuPreference=2;', '/f']
    ])
  })

  it('changes nothing when reg.exe cannot read the key either', async () => {
    answerReg({ value: [1, ''], key: 1 })
    await sync()
    expect(writes()).toEqual([])
  })
})
