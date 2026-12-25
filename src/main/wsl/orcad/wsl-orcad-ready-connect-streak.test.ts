// @orca-isolated-worker -- vi.mock stands in for every deploy step before the ready answer.
// A WSL connect that ends ready launched nothing of its own (an admission served the running
// server), yet it proves the host serves: an earlier run of launch refusals there is over.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  endOrcadLaunchBlockStreak,
  orcadLaunchBlockStreakKey,
  retryOrcadLaunchBlock,
  setOrcadLaunchBlockClockForTests
} from '../../managed-server/activation/orcad-launch-blocked'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { deployAndLaunchWslOrcad } from './wsl-orcad-deploy'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp/orca-user-data' })
}))
vi.mock('./wsl-orcad-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: { activationRecord: { active: '0.1.0+aa01' }, serverTarget: {} },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../managed-server/lifecycle/orcad-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedOrcadSlot: () => ({})
}))
vi.mock('./wsl-orcad-connect-state-snapshot', () => ({
  wslOrcadConnectStateHints: () => ({ instanceLock: () => undefined })
}))
vi.mock('../../managed-server/activation/orcad-activation-recovery', () => ({
  recoverInterruptedOrcadActivation: async () => ({ outcome: 'none' })
}))
vi.mock('./wsl-orcad-instance-adoption', () => ({
  adoptUnrecordedWslOrcad: async () => ({ outcome: 'none' })
}))
vi.mock('./wsl-orcad-install-refusal', () => ({ refuseUninstalled: async () => {} }))
vi.mock('../../orcad/artifact-slots/orcad-artifact-materializer', () => ({
  materializeOrcadArtifact: async () => '/tmp/orcad'
}))
vi.mock('../../managed-server/install/remote-versioned-install', async (original) => ({
  ...(await original<object>()),
  readLocalFullVersion: () => '0.1.0+aa01'
}))
vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('./wsl-orcad-active-probe', async (original) => ({
  ...(await original<object>()),
  readWslOrcadPid: async () => 42
}))
// The admission serves the running server through the deploy's own ready answer.
vi.mock('./wsl-orcad-update-admission', async (original) => ({
  ...(await original<object>()),
  admitWslOrcadLaunch: async (
    _admission: unknown,
    _name: string,
    readyLaunch: (serving: { fullVersion: string; readiness: object }) => Promise<object>
  ) => readyLaunch({ fullVersion: '0.1.0+aa01', readiness: {} })
}))

const transport = {
  getTarget: () => ({ kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps only name the target.
const conn = transport as unknown as OrcadHostTransport
const key = orcadLaunchBlockStreakKey(conn, '/home/u/.orca-remote/.orcad-activation-transaction')
let clockMs = 0

beforeEach(() => {
  clockMs = 0
  setOrcadLaunchBlockClockForTests(() => clockMs)
})

afterEach(() => {
  setOrcadLaunchBlockClockForTests(null)
  endOrcadLaunchBlockStreak(key)
})

describe('a WSL connect that ends ready', () => {
  it('ends the host’s run of launch refusals', async () => {
    expect(retryOrcadLaunchBlock(key, 'M1')).toBe(true)
    clockMs += 40_000
    expect(retryOrcadLaunchBlock(key, 'M1')).toBe(true)
    const launch = await deployAndLaunchWslOrcad('Ubuntu', {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an adopted holder is never released.
      holder: {} as WslDistroHolder,
      createTransport: () => conn,
      readRegistryId: async () => null
    })
    expect(launch).toMatchObject({ outcome: 'ready', pid: 42 })
    // Without the reset this third refusal, 40 s after the first, would surface.
    expect(retryOrcadLaunchBlock(key, 'M1')).toBe(true)
  })
})
