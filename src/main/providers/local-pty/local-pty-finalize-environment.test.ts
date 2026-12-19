import { afterEach, expect, it, vi } from 'vitest'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../../shared/shell/launch/windows-path-budget'
import { finalizeLocalPtySpawnEnvironment } from './local-pty-finalize-environment'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'

afterEach(() => {
  vi.restoreAllMocks()
})

it('strips legacy terminal shim directories before bounding Windows PATH', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const legacyShimDir = 'C:\\Users\\me\\AppData\\Roaming\\orca\\orca-terminal-attribution\\win32'
  const tailTool = 'C:\\RealTool\\bin'
  const entries = ['C:\\Windows\\System32']
  let baseLength = entries[0].length + 1 + tailTool.length
  let index = 0
  while (baseLength + 70 < WINDOWS_SAFE_PATH_MAX_CHARS) {
    const entry = `C:\\Tools\\Dir_${String(index++).padStart(4, '0')}_${'x'.repeat(45)}`
    entries.push(entry)
    baseLength += entry.length + 1
  }
  entries.push(tailTool)
  const withoutShim = entries.join(';')
  const withShim = [legacyShimDir, ...entries].join(';')
  expect(withoutShim.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  expect(withShim.length).toBeGreaterThan(WINDOWS_SAFE_PATH_MAX_CHARS)

  const env: Record<string, string> = {
    SystemRoot: 'C:\\Windows',
    PATH: withShim
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Windows finalization without worktreeId reads only shellPath from the plan.
  const plan = { shellPath: 'C:\\Windows\\System32\\powershell.exe' } as LocalPtyLaunchPlan
  finalizeLocalPtySpawnEnvironment({
    spawn: { cols: 80, rows: 24 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: history is disabled when worktreeId is omitted.
    getOptions: () => ({}) as LocalPtyProviderOptions,
    plan,
    env
  })

  const segments = env.PATH.split(';')
  expect(segments).not.toContain(legacyShimDir)
  expect(segments).toContain(tailTool)
  expect(env.PATH.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
})
