import { beforeEach, expect, it, vi } from 'vitest'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const answers = vi.hoisted(() => ({ swVers: async (): Promise<string> => '' }))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<object>()),
  execCommand: () => answers.swVers()
}))
vi.mock('../../bun-runtime/linux-server-selection', () => ({ linuxServerSelection: () => 'on' }))
vi.mock('../activation/orcad-runtime-fallback-store', () => ({
  readOrcadRuntimeFallbackState: async () => ({
    schemaVersion: 1,
    pairs: [{ bun: 'bun-build', node: 'node-build', bunRuntime: '1.5.0' }],
    crashes: [],
    failed: null
  })
}))

const connect = async () => {
  const { orcadForConnect } = await import('./orcad-bun-offer')
  return orcadForConnect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the host and target; every command is faked above.
    {
      connection: {},
      host: getRemoteHostPlatform('darwin-arm64'),
      serverTarget: 'darwin-arm64'
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the active build is read.
    { active: 'bun-build' } as OrcadActivationRecord,
    'node-build',
    'bun-build'
  )
}

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))

// Otherwise one failed command restarts a serving server, or fails the connect.
it.each([
  ['fails', () => Promise.reject(new Error('sw_vers: command failed'))],
  ['answers nothing', async () => ''],
  ['answers something else', async () => 'Welcome to this Mac\n26.1\n']
])('keeps the serving Bun server when sw_vers %s', async (_name, answer) => {
  answers.swVers = answer
  expect(await connect()).toEqual({ version: 'bun-build', switchesRuntime: false })
})

it('leaves Bun on a macOS version that was never tested', async () => {
  answers.swVers = async () => '99.0.1\n'
  expect(await connect()).toEqual({
    version: 'node-build',
    switchesRuntime: true,
    leavesBun: 'bun-build'
  })
})
