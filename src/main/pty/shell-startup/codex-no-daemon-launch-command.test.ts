import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }))
vi.mock('@orca/process-host', () => ({ runProcess }))

import { planCodexNoDaemonLaunch } from './codex-no-daemon-launch-command'

describe('planCodexNoDaemonLaunch', () => {
  const platform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    runProcess.mockResolvedValue({ stdout: '  --no-daemon  Run without the daemon' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    runProcess.mockReset()
  })

  const plan = (command: string) =>
    planCodexNoDaemonLaunch({
      command,
      executesOnThisHost: true,
      shellOverride: 'powershell.exe',
      env: {},
      cwd: undefined
    })

  it('adds --no-daemon after a Codex path behind the PowerShell call operator', async () => {
    await expect(plan('& "/opt/Codex App/codex" --model x')).resolves.toBe(
      '& "/opt/Codex App/codex" --no-daemon --model x'
    )
    expect(runProcess).toHaveBeenCalledWith(
      expect.objectContaining({ program: '/opt/Codex App/codex' })
    )
  })

  it('leaves a call operator in front of anything but Codex alone', () => {
    expect(plan('& "/opt/Vendor/agent" --model x')).toBeNull()
    expect(runProcess).not.toHaveBeenCalled()
  })
})
