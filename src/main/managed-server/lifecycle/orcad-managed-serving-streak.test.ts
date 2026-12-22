// An SSH host whose managed server answers through the tunnel serves: an earlier run of launch
// refusals there is over, even though this check launched nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  endOrcadLaunchBlockStreak,
  orcadLaunchBlockStreakKey,
  retryOrcadLaunchBlock,
  setOrcadLaunchBlockClockForTests
} from '../activation/orcad-launch-blocked'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import {
  ensureManagedOrcadServing,
  forgetManagedOrcadServingVerdict
} from './orcad-managed-serving'

const transport = {
  getTarget: () => ({ id: 'ssh-1', label: 'box' }),
  getConnectGeneration: () => 1
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an answering tunnel needs only the target and generation.
const connection = transport as unknown as OrcadHostTransport
const key = orcadLaunchBlockStreakKey(
  connection,
  '/home/u/.orca-remote/.orcad-activation-transaction'
)
let clockMs = 0

function servingInput(answeredAt?: number): Parameters<typeof ensureManagedOrcadServing>[0] {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: serving reads only the id.
    environment: { id: 'env-1' } as KnownRuntimeEnvironment,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an answering tunnel never reads the target.
    target: { label: 'box' } as SshTarget,
    connection,
    remotePort: 6800,
    probe: async () => true,
    ...(answeredAt === undefined ? {} : { answeredAt: () => answeredAt })
  }
}

async function twoRefusalsThenServing(answeredAt?: number): Promise<boolean> {
  expect(retryOrcadLaunchBlock(key, 'M1')).toBe(true)
  clockMs += 40_000
  expect(retryOrcadLaunchBlock(key, 'M1')).toBe(true)
  await expect(ensureManagedOrcadServing(servingInput(answeredAt), () => 1_000)).resolves.toEqual({
    state: 'serving'
  })
  // Without the reset this third refusal, 40 s after the first, would surface.
  return retryOrcadLaunchBlock(key, 'M1')
}

beforeEach(() => {
  clockMs = 0
  setOrcadLaunchBlockClockForTests(() => clockMs)
})

afterEach(() => {
  setOrcadLaunchBlockClockForTests(null)
  endOrcadLaunchBlockStreak(key)
  forgetManagedOrcadServingVerdict('env-1')
})

describe('an SSH managed server that answers', () => {
  it('ends the host’s run of launch refusals when the tunnel probe answers', async () => {
    expect(await twoRefusalsThenServing()).toBe(true)
  })

  it('ends it on a recent control-socket answer too', async () => {
    expect(await twoRefusalsThenServing(900)).toBe(true)
  })
})
