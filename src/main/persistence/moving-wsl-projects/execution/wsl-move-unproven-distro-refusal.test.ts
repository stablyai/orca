import { expect, it, vi } from 'vitest'
import { ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { prepareWslMove } from './wsl-move-driver-plan'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true
}))

/** Only the host's connect: planning, exporting or asking about terminals would throw. */
function depsWithUnprovenHost(): WslMoveDriverDeps {
  const deps = {
    userDataPath: '/unused',
    connectHost: async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      capabilities: [ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY],
      serverState: 'restart-offered'
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only these.
  return deps as unknown as WslMoveDriverDeps
}

it('refuses a move before anything pauses when the host cannot prove its distro', async () => {
  expect(
    await prepareWslMove(depsWithUnprovenHost(), { distro: 'Ubuntu' }, 'move-1', new Date(0))
  ).toEqual({
    outcome: 'refused',
    code: 'wsl_move_host_update_required',
    detail: 'host-distro-id-unproven'
  })
})
