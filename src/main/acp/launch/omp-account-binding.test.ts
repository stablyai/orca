import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { acpLaunchSpecFor } from './acp-launch-registry'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('pins OMP ACP chats to the PI_CONFIG_DIR agent folder when PI_CODING_AGENT_DIR is unset', async () => {
  vi.stubEnv('PI_CODING_AGENT_DIR', undefined)
  vi.stubEnv('PI_CONFIG_DIR', undefined)
  const home = await acpLaunchSpecFor('omp')?.account.resolve({
    launchEnv: { PI_CONFIG_DIR: '.omp-work' },
    stateDirectory: '/tmp/orca-state'
  })
  expect(home).toEqual({
    variable: 'PI_CODING_AGENT_DIR',
    path: join(homedir(), '.omp-work', 'agent')
  })
})
