import { expect, it } from 'vitest'
import { formatEmulatorProbe } from './emulator-probe'

it.each([
  { text: 'hunter2', sensitive: true, device: 'emulator-5554' },
  { params: { text: 'hunter2' }, error: 'failed' },
  { command: 'type hunter2' },
  { bin: 'adb', args: ['-s', 'emulator-5554', 'shell', 'input', 'text', "'hunter2'"] },
  { bin: 'adb', args: ['-s', 'emulator-5554', 'shell', "input text 'hunter2'"] }
])('keeps typed text out of the probe log', (data) => {
  const line = formatEmulatorProbe('info', 'rpc emulator.type', data)
  expect(line).toContain('[redacted]')
  expect(line).not.toContain('hunter2')
})
