import { expect, it, vi } from 'vitest'
import { daemonPtyCwdDenialCaptureSchema } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'

const steps: string[] = []
const track = vi.hoisted(() => vi.fn())

vi.mock('../../telemetry/client', () => ({ isTelemetryEnabled: () => true, track }))
vi.mock('../executable-host/macos/daemon-mac-code-identity', () => ({
  inspectMacProcessCodeIdentity: async () => ({
    executablePath: '/Applications/Example.app/helper'
  })
}))
vi.mock('./tcc-denial-signature-checks', () => ({
  checkHelperSignatures: async () => ({ live: 'pass', diskCopy: 'pass' })
}))
vi.mock('./daemon-full-disk-access-status', () => ({
  getTerminalHostsFullDiskAccessStatus: async () => {
    steps.push('access test')
    return 'denied'
  }
}))
vi.mock('@orca/process-host', () => ({
  runProcess: async () => {
    // An access test started alongside the log read gets to run first.
    await import('./daemon-full-disk-access-status')
    await new Promise((resolve) => setImmediate(resolve))
    steps.push('log read')
    return {
      code: 0,
      stdout: `${JSON.stringify({ eventMessage: 'System Policy: helper(4242) deny(1) file-read-data /Users/example/Documents' })}\n`,
      stderr: '',
      timedOut: false
    }
  }
}))

it('reads the log before testing the helper, and sends only allow-listed values', async () => {
  const { prepareTccDenialCapture, runTccDenialCapture } = await import('./tcc-denial-capture')
  const start = await prepareTccDenialCapture(
    { pid: 4242, startedAtMs: 1, launchNonce: 'nonce' },
    'documents',
    1_800_000_000_000,
    async () => ({ dataless: 'no', icloud: 'no', volumeType: 'apfs' })
  )
  await runTccDenialCapture(start!)

  expect(steps).toEqual(['log read', 'access test'])
  const props = track.mock.calls[0]?.[1]
  expect(daemonPtyCwdDenialCaptureSchema.parse(props)).toMatchObject({
    kernel_deny: 'yes',
    full_disk_access: 'denied'
  })
  expect(JSON.stringify(props)).not.toMatch(/example|4242|\//i)
})
