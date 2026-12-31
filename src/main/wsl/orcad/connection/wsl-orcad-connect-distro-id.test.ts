// @orca-isolated-worker -- vi.mock stands in for the guest and every deploy step.
// A connect whose server lacks the distro's registry id restarts it, also right after installing it.
import { beforeEach, expect, it, vi } from 'vitest'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { WslDistroHolder } from '../../discovery/wsl-distro-holder-types'
import { deployAndLaunchWslOrcad } from '../wsl-orcad-deploy'
import type { readWslOrcadIncumbent } from '../wsl-orcad-incumbent'

const VERSION = '0.1.0+aa01'
const DISTRO_ID = '11111111-2222-3333-4444-555555555555'

const guest = vi.hoisted((): { active: string | null; serverId: string | null; stops: number } => ({
  active: null,
  serverId: null,
  stops: 0
}))

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp/orca-user-data' })
}))
vi.mock('../wsl-orcad-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: {
      activationRecord: { active: guest.active },
      serverTarget: {},
      host: { os: 'linux' },
      remoteHome: '/home/u'
    },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedOrcadSlot: () => ({}),
  managedOrcadInstallDir: () => '/home/u/.orca-remote/orcad'
}))
vi.mock('./wsl-orcad-connect-state-snapshot', () => ({
  wslOrcadConnectStateHints: () => ({
    instanceLock: () => undefined,
    deployPreRead: () => undefined
  })
}))
vi.mock('../../../managed-server/activation/orcad-activation-recovery', () => ({
  recoverInterruptedOrcadActivation: async () => ({ outcome: 'none' })
}))
vi.mock('../../../managed-server/activation/orcad-activation-record-store', async (original) => ({
  ...(await original<object>()),
  readOrcadActivationRecord: async () => ({ active: guest.active })
}))
vi.mock('../wsl-orcad-instance-adoption', () => ({
  adoptUnrecordedWslOrcad: async () => ({ outcome: 'none' })
}))
vi.mock('../wsl-orcad-install-refusal', () => ({ refuseUninstalled: async () => {} }))
vi.mock('../../../orcad/artifact-slots/orcad-artifact-materializer', () => ({
  materializeOrcadArtifact: async () => '/tmp/orcad'
}))
vi.mock('../../../managed-server/install/orcad-local-build-hash', async (original) => ({
  ...(await original<object>()),
  computeLocalOrcadBuildHash: () => 'aa01'
}))
vi.mock('../../../managed-server/install/remote-versioned-install', async (original) => ({
  ...(await original<object>()),
  readLocalFullVersion: () => '0.1.0+aa01'
}))
vi.mock('../../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('../wsl-orcad-update-admission', async (original) => ({
  ...(await original<object>()),
  admitWslOrcadLaunch: async ({ record }: { record: object }) => record
}))
vi.mock('../wsl-orcad-one-fence-deploy', () => ({
  deployWslOrcadWithOneFence: async () => {
    const outcome = guest.active ? 'already-active' : 'activated'
    guest.active = '0.1.0+aa01'
    return { deployed: { outcome, fullVersion: '0.1.0+aa01' }, woken: true }
  }
}))
vi.mock('../wsl-orcad-version-gc-memo', () => ({ pruneWslOrcadVersionsUntilClean: async () => {} }))
vi.mock('../../../managed-server/activation/orcad-active-readiness', async (original) => ({
  ...(await original<object>()),
  assertActiveOrcadLive: () => {},
  activeOrcadReadinessFromOutput: () => ({ boundEndpoint: null })
}))
// The guest's answer to the serving probe: alive, ready, its pid, and how it was started.
vi.mock('../../../managed-server/install/orcad-remote-runtime-control', async (original) => ({
  ...(await original<object>()),
  readOrcadRemote: async () => {
    const end = '\n__ORCA_ACTIVE_PROBE_END__\n'
    const id = guest.serverId ? `ORCA_WSL_DISTRO_GUID=${guest.serverId}\n` : ''
    return `LIVE${end}{}${end}77\n__ORCA_WSL_HOST_LAUNCH__\n${id}`
  }
}))
vi.mock('../../../managed-server/lifecycle/orcad-idle-restart-stop', () => ({
  stopIdleOrcadForRestart: async () => {
    guest.stops += 1
    return { state: 'retired', version: '0.1.0+aa01' }
  }
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-wake', async (original) => ({
  ...(await original<object>()),
  wakeStoppedManagedOrcad: async () => {
    guest.serverId = '11111111-2222-3333-4444-555555555555'
    return { outcome: 'started' }
  }
}))

// As the real count: a record that names no active server cannot be counted.
const readIncumbent: typeof readWslOrcadIncumbent = async ({ context }) => ({
  census: {
    ...UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    ...(context.activationRecord.active === VERSION
      ? { liveSessions: 0, inProcessSessions: 0, chatSessions: 0, answered: true }
      : {})
  },
  readiness: null,
  recount: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  releaseAdmission: async () => {}
})

function connect(distro: string, ...registryReads: (string | null)[]) {
  const transport = {
    getTarget: () => ({ kind: 'wsl', id: `wsl:${distro}`, distro, label: distro })
  }
  return deployAndLaunchWslOrcad(distro, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an adopted holder is never released.
    holder: {} as WslDistroHolder,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps only name the target.
    createTransport: () => transport as unknown as OrcadHostTransport,
    readRegistryId: async () => registryReads.shift() ?? null,
    readIncumbent
  })
}

beforeEach(() => {
  Object.assign(guest, { active: null, serverId: null, stops: 0 })
})

it('restarts the server it just installed when that one started without the id', async () => {
  const launch = await connect('Fresh', null, DISTRO_ID)
  expect(launch).toMatchObject({ outcome: 'ready', distroId: DISTRO_ID })
  expect(launch).not.toHaveProperty('deferredUpdate')
  expect(guest).toMatchObject({ stops: 1, serverId: DISTRO_ID })
})

it('leaves a server alone that was started with the id', async () => {
  Object.assign(guest, { active: VERSION, serverId: DISTRO_ID })
  expect(await connect('Healthy', DISTRO_ID)).toMatchObject({ outcome: 'ready' })
  expect(guest.stops).toBe(0)
})
