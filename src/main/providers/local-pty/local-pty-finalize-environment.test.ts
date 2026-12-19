import { afterEach, expect, it, vi } from 'vitest'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../../shared/shell/launch/windows-path-budget'
import { finalizeLocalPtySpawnEnvironment } from './local-pty-finalize-environment'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'

afterEach(() => {
  vi.restoreAllMocks()
})

it('strips expanded legacy terminal shims before bounding Windows PATH so trailing dirs fit', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const legacyShim = 'C:\\Users\\dev\\AppData\\Local\\orca-terminal-attribution\\win32'
  const system = 'C:\\Windows\\System32'
  const trailingDir = 'C:\\Tools\\KeepMe\\bin'
  const fillerPrefix = 'C:\\Fill\\'
  const filler = `${fillerPrefix}${'x'.repeat(WINDOWS_SAFE_PATH_MAX_CHARS - system.length - trailingDir.length - fillerPrefix.length - 2)}`
  const env: Record<string, string> = {
    SystemRoot: 'C:\\Windows',
    OLD_SHIM: legacyShim,
    PATH: ['%OLD_SHIM%', system, filler, trailingDir].join(';')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Windows local finalizer without history reads only shellPath, cwd, and WSL flags.
  const plan = { shellPath: 'powershell.exe', cwd: 'C:\\work' } as LocalPtyLaunchPlan
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no worktreeId is set, so getOptions is never read.
  const options = {} as LocalPtyProviderOptions

  finalizeLocalPtySpawnEnvironment({
    spawn: { cols: 80, rows: 24 },
    getOptions: () => options,
    plan,
    env
  })

  const entries = env.PATH.split(';')
  expect(entries).not.toContain(legacyShim)
  expect(entries).not.toContain('%OLD_SHIM%')
  expect(entries).toContain(trailingDir)
})
