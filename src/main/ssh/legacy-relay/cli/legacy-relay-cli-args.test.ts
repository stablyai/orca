import { expect, test } from 'vitest'
import { createLegacyRelayCliServer } from './legacy-relay-cli-server'

const server = createLegacyRelayCliServer({
  targetId: 'relay-help',
  runtime: () => null,
  remoteCliControl: () => true,
  livePane: () => null
})
const send = (...args: string[]) =>
  server.cli({ argv: ['orchestration', 'send', ...args] }, new AbortController().signal)

test.each([
  ['--model', '-h'],
  ['--effort', '-h'],
  ['--model', '--help'],
  ['--effort', '--help']
])('the legacy relay returns help with exit 0 for %s %s', async (flag, help) => {
  await expect(send(flag, help)).resolves.toMatchObject({
    exitCode: 0,
    stdout: expect.stringContaining('for full orca help'),
    stderr: ''
  })
})

test.each(['--model', '--effort'])(
  'the legacy relay still refuses a missing %s value',
  async (flag) => {
    await expect(send(flag)).rejects.toThrow('Model and effort overrides cannot be relayed')
    await expect(send(flag, '--json')).rejects.toThrow(
      'Model and effort overrides cannot be relayed'
    )
  }
)
