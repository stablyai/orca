// @orca-isolated-worker -- vi.mock stands in for the deploy's hold, recovery, install and update steps.
// #72806 QA: an update deferred over an incumbent the slot guard refused keeps that refusal, so the
// deferred connect's error carries it and liveness holds instead of relaunching.
import { expect, it, vi } from 'vitest'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { deployAndLaunchWslOrcad } from './wsl-orcad-deploy'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp' })
}))
vi.mock('./wsl-orcad-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: { activationRecord: { active: '0.1.0+old' }, serverTarget: {} },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../managed-server/lifecycle/orcad-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedOrcadSlot: () => ({})
}))
vi.mock('./wsl-orcad-connect-state-snapshot', () => ({
  wslOrcadConnectStateHints: () => ({ instanceLock: () => undefined, deployPreRead: () => ({}) })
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
  readLocalFullVersion: () => '0.1.0+new'
}))
vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('./wsl-orcad-one-fence-deploy', () => ({
  deployWslOrcadWithOneFence: async () => ({
    deployed: {
      outcome: 'installed-not-activated',
      code: 'orcad_update_terminal_census_unavailable',
      reason: 'deferred',
      fullVersion: '0.1.0+new'
    },
    woken: false
  })
}))
vi.mock('./wsl-orcad-failed-install-removal', () => ({
  removeFailedFreshWslOrcadInstall: async () => {}
}))
vi.mock('./wsl-orcad-update-admission', () => ({
  admitWslOrcadLaunch: async (args: { record: object }) => args.record,
  readRestoredWslOrcadRecord: async () => null,
  recordWslOrcadUpdateFailure: () => {},
  wslOrcadDeferralFailure: () => null,
  wslOrcadDeployPolicy: () => ({}),
  wslOrcadDeferredUpdate: async () => ({
    candidateVersion: '0.1.0+new',
    code: 'orcad_update_terminal_census_unavailable',
    reason: 'deferred',
    forceable: true
  })
}))

it('carries the refused incumbent onto the deferred launch', async () => {
  const s2 = new OrcadLaunchBlockedError('S2', false)
  const launch = await deployAndLaunchWslOrcad('Ubuntu', {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps never use the holder or transport.
    holder: {} as WslDistroHolder,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    createTransport: () => ({}) as OrcadHostTransport,
    readRegistryId: async () => null,
    readIncumbent: async () => ({
      census: UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
      readiness: null,
      recount: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
      releaseAdmission: async () => {},
      launchBlocked: s2
    })
  })
  expect(launch).toMatchObject({ outcome: 'deferred', launchBlocked: s2 })
})
