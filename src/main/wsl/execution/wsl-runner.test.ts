import { afterEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { getWslGuestEnvironment } from './wsl-guest-environment'
import { runWslProcess } from './wsl-runner'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('./wsl-guest-environment', () => ({ getWslGuestEnvironment: vi.fn() }))

afterEach(() => {
  vi.clearAllMocks()
})

it('cancels a pending preferred loginPath probe without spawning wsl.exe when aborted', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  const immediate = await runWslProcess({
    distro: 'Ubuntu',
    loginPath: 'preferred',
    script: 'true',
    signal: preAborted.signal
  })
  expect(immediate).toMatchObject({ environmentResolved: false, code: null, timedOut: false })
  expect(getWslGuestEnvironment).not.toHaveBeenCalled()
  expect(runProcess).not.toHaveBeenCalled()

  let resolveProbe: ((value: null) => void) | undefined
  vi.mocked(getWslGuestEnvironment).mockImplementationOnce(
    () =>
      new Promise<null>((resolve) => {
        resolveProbe = resolve
      })
  )
  const controller = new AbortController()
  const pending = runWslProcess({
    distro: 'Ubuntu',
    loginPath: 'preferred',
    script: 'true',
    signal: controller.signal
  })
  await vi.waitFor(() => expect(getWslGuestEnvironment).toHaveBeenCalledTimes(1))
  controller.abort()

  const cancelled = await pending
  expect(cancelled).toMatchObject({ environmentResolved: false, code: null, timedOut: false })
  expect(runProcess).not.toHaveBeenCalled()
  resolveProbe?.(null)
})

it("signals its distro launched, so a background gate's held stopped answer ends", async () => {
  const { onWslDistroLaunchSignal } = await import('../discovery/wsl-distro-launch-signal')
  const launched: string[] = []
  const stop = onWslDistroLaunchSignal((distro) => launched.push(distro))
  vi.mocked(runProcess).mockResolvedValueOnce({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
  await runWslProcess({ distro: 'Ubuntu', loginPath: 'none', script: 'true' })
  stop()
  expect(launched).toEqual(['Ubuntu'])
})
