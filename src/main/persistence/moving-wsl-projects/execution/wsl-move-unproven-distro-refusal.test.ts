import { expect, it, vi } from 'vitest'
import { ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { prepareWslMove } from './wsl-move-driver-plan'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true
}))

/** Only the host's connect: planning, exporting or asking about terminals would throw. */
function depsWithUnprovenHost(
  verdict: Awaited<ReturnType<WslMoveDriverDeps['checkDistro']>> = 'present'
) {
  const connectHost = vi.fn(async () => ({
    environmentId: 'wsl:Ubuntu',
    name: 'Ubuntu',
    capabilities: [ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY],
    serverState: 'restart-offered'
  }))
  const deps = {
    userDataPath: '/unused',
    checkDistro: async () => verdict,
    connectHost
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only these.
  return { deps: deps as unknown as WslMoveDriverDeps, connectHost }
}

it('refuses a move before anything pauses when the host cannot prove its distro', async () => {
  expect(
    await prepareWslMove(depsWithUnprovenHost().deps, { distro: 'Ubuntu' }, 'move-1', new Date(0))
  ).toEqual({
    outcome: 'refused',
    code: 'wsl_move_host_update_required',
    detail: 'host-distro-id-unproven'
  })
})

it.each([
  ['replaced', 'wsl_move_distro_replaced'],
  ['unknown', 'wsl_move_distro_unverified']
] as const)(
  'connects no host, so installs nothing, when the distro is %s',
  async (verdict, code) => {
    const { deps, connectHost } = depsWithUnprovenHost(verdict)
    expect(await prepareWslMove(deps, { distro: 'Ubuntu' }, 'move-1', new Date(0))).toEqual({
      outcome: 'refused',
      code
    })
    expect(connectHost).not.toHaveBeenCalled()
  }
)
