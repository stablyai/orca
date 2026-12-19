import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess } = vi.hoisted(() => ({
  runProcess: vi.fn(async (_options: { args: string[] }) => ({
    code: 0,
    stdout: '',
    stderr: '',
    timedOut: false
  }))
}))

vi.mock('@orca/process-host', () => ({ runProcess }))

import { writeWindowsUserPath } from './cli-privileged-processes'

async function writtenScript(value: string, expandable: boolean): Promise<string> {
  await writeWindowsUserPath(value, expandable)
  return runProcess.mock.lastCall?.[0].args.at(-1) ?? ''
}

describe('writeWindowsUserPath', () => {
  beforeEach(() => {
    runProcess.mockClear()
  })

  it('writes an expandable Path as ExpandString, failing loudly, then broadcasts', async () => {
    const script = await writtenScript(`"%LOCALAPPDATA%\\agy\\bin";C:\\O'Brien\\bin`, true)
    expect(script).toContain(
      "$ErrorActionPreference = 'Stop'; [Microsoft.Win32.Registry]::SetValue('HKEY_CURRENT_USER\\Environment', 'Path', '\"%LOCALAPPDATA%\\agy\\bin\";C:\\O''Brien\\bin', [Microsoft.Win32.RegistryValueKind]::ExpandString); [Environment]::SetEnvironmentVariable('OrcaUserPathBroadcast', $null, 'User')"
    )
    expect(script).not.toContain("SetEnvironmentVariable('Path'")
  })

  it('keeps a REG_SZ Path on SetEnvironmentVariable', async () => {
    const script = await writtenScript('C:\\Tools', false)
    expect(script).toMatch(
      /\[Environment\]::SetEnvironmentVariable\('Path', 'C:\\Tools', 'User'\)$/
    )
    expect(script).not.toContain('ExpandString')
  })

  it('deletes Path through SetEnvironmentVariable when the value is empty', async () => {
    const script = await writtenScript('', true)
    expect(script).toMatch(/\[Environment\]::SetEnvironmentVariable\('Path', '', 'User'\)$/)
    expect(script).not.toContain('ExpandString')
  })
})
