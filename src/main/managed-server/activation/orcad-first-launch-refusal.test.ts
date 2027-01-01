// A first server the slot guard refuses must keep that refusal typed: Add offers to set old files aside from it.
import { afterEach, expect, it, vi } from 'vitest'
import {
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  type OrcadTerminalCensus
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { WslOrcadLaunchDeferredError } from '../../wsl/orcad/connection/wsl-orcad-connection-errors'
import { offersSetAsideLeftovers } from '../../wsl/orcad/wsl-orcad-set-aside-leftovers'
import { emptyOrcadActivationRecord } from './orcad-activation-record'
import { FakeOrcadHost, NEW } from './orcad-activation-host-test-harness'
import { activateInstalledOrcad } from './orcad-installed-activation'

const guest = vi.hoisted((): { host: FakeOrcadHost | null } => ({ host: null }))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    if (command.includes('nohup')) {
      throw sshCommandExitError(
        command,
        1,
        'ORCAD_LAUNCH_BLOCKED\nORCAD_LAUNCH_BLOCKED_REASON=U:UNKNOWN\n'
      )
    }
    return guest.host?.exec(command)
  }
}))
vi.mock('./orcad-candidate-preflight', () => ({
  preflightOrcadCandidate: async () => ({ hostDaemonProtocols: undefined })
}))
vi.mock('../install/orcad-local-build-hash', () => ({
  computeLocalOrcadBuildHash: () => 'abc123def4567890'
}))
vi.mock('../host-state/orcad-snapshot-room', async (original) => ({
  ...(await original<object>()),
  orcadSnapshotRoomRefusal: async () => null
}))

const nothingRuns: OrcadTerminalCensus = {
  ...UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  liveSessions: 0,
  inProcessSessions: 0,
  chatSessions: 0,
  answered: true
}

afterEach(() => vi.restoreAllMocks())

it('a refused first Add offers to set old server files aside', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  guest.host = new FakeOrcadHost()
  const result = await activateInstalledOrcad(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
      conn: {} as OrcadHostTransport,
      host: getRemoteHostPlatform('linux-x64'),
      remoteHome: '/home/u',
      nodePath: '/usr/bin/node',
      userDataDir: '/home/u/.orca',
      bindHost: '127.0.0.1',
      port: 7777,
      localOrcadDir: '/tmp/orcad',
      census: nothingRuns,
      censusRecord: emptyOrcadActivationRecord(),
      recountCensus: async () => nothingRuns,
      releaseIncumbentAdmission: async () => {}
    },
    NEW,
    `/home/u/.orca-remote/orcad-${NEW}`,
    { retain: () => {}, retainOnError: () => {}, recovered: () => {} }
  )
  if (result.outcome !== 'installed-not-activated') {
    throw new Error(`the launch was not refused: ${JSON.stringify(result)}`)
  }
  const error = new WslOrcadLaunchDeferredError({
    outcome: 'deferred',
    distro: 'Ubuntu',
    candidateVersion: NEW,
    code: result.code,
    reason: result.reason,
    forceable: false,
    ...(result.launchBlocked ? { launchBlocked: result.launchBlocked } : {})
  })
  expect(offersSetAsideLeftovers(error)).toBe(true)
})
