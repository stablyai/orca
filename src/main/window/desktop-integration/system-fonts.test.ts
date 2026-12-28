import { afterEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'

type RunProcessSpec = Parameters<typeof runProcess>[0]
type RunProcessResult = Awaited<ReturnType<typeof runProcess>>

let mode: 'timeout' | 'empty' | 'fonts' = 'timeout'

function mockOutputForProgram(program: string): string {
  if (program.endsWith('osascript')) {
    return mode === 'empty' ? '[]' : JSON.stringify(['SF Mono', 'Inter'])
  }
  if (program === 'system_profiler') {
    return JSON.stringify({
      SPFontsDataType:
        mode === 'empty' ? [] : [{ typefaces: [{ family: 'SF Mono' }, { family: 'Inter' }] }]
    })
  }
  return mode === 'empty' ? '' : 'SF Mono\nInter\n'
}

vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: RunProcessSpec): Promise<RunProcessResult> => {
    if (mode === 'timeout') {
      return { code: null, signal: 'SIGKILL', stdout: '', stderr: '', timedOut: true }
    }
    return {
      code: 0,
      signal: null,
      stdout: mockOutputForProgram(spec.program),
      stderr: '',
      timedOut: false
    }
  }
}))

describe('listSystemFontFamilies', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    mode = 'timeout'
  })

  it('retries after a transient failure or empty OS output and caches once fonts are read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { listSystemFontFamilies } = await import('./system-fonts')

    mode = 'timeout'
    expect(await listSystemFontFamilies()).toEqual([])

    mode = 'empty'
    expect(await listSystemFontFamilies()).toEqual([])

    mode = 'fonts'
    expect(await listSystemFontFamilies()).toEqual(['Inter', 'SF Mono'])

    // Once populated, a later transient OS error still serves the cached font list.
    mode = 'timeout'
    expect(await listSystemFontFamilies()).toEqual(['Inter', 'SF Mono'])
  })
})
