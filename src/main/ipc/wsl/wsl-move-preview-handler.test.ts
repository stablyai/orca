import { expect, it, type Mock, vi } from 'vitest'
import type { WslMovePreview } from '#shared/wsl-move/wsl-move-driver-types'
import type * as PreviewDriver from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type * as OrchestratorStart from './wsl-move-orchestrator-start'

type State = {
  handlers: Map<string, (...args: unknown[]) => unknown>
  track: Mock
  preview: WslMovePreview | null
  orchestrator: WslMoveOrchestrator | null
}
const state = vi.hoisted((): State => ({
  handlers: new Map(),
  track: vi.fn(),
  preview: null,
  orchestrator: null
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: () => {}
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslHostsAcceptNewWork: () => true,
  wslHostsOptedIn: () => true
}))
vi.mock(
  '../../persistence/moving-wsl-projects/execution/wsl-move-driver-preview',
  async (importOriginal) => {
    const driver = await importOriginal<typeof PreviewDriver>()
    return {
      ...driver,
      previewWslMove: async (...args: Parameters<typeof driver.previewWslMove>) =>
        state.preview ?? (await driver.previewWslMove(...args))
    }
  }
)
vi.mock('./wsl-move-orchestrator-start', async (importOriginal) => ({
  ...(await importOriginal<typeof OrchestratorStart>()),
  currentWslMoveOrchestrator: () => state.orchestrator
}))
vi.mock('../../telemetry/client', () => ({ track: state.track }))

import { registerWslMoveHandlers } from './wsl-move-handlers'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import {
  fakePorts,
  ready
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'

it("reports a failed preview in the dialog as the user's", async () => {
  const driverDeps = (): never => {
    throw new Error('wsl_move_already_in_flight')
  }
  registerWslMoveHandlers(
    () => '/nowhere',
    () => true,
    driverDeps
  )
  const preview = state.handlers.get('wslMove:preview')
  await expect(preview?.({ sender: { id: 1 } }, { distro: 'Ubuntu' })).rejects.toThrow(
    'wsl_move_already_in_flight'
  )
  expect(state.track).toHaveBeenCalledWith(
    'wsl_move',
    expect.objectContaining({
      outcome: 'preview_failed',
      reset_reason: 'move_in_flight',
      initiator: 'user'
    })
  )
})

// A count that starts again ends the hold that keeps every project of the distro usable.
it('counts failed tries from zero only after a check of everything left', async () => {
  const ports = fakePorts()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
  const orchestrator = new WslMoveOrchestrator(ports)
  state.orchestrator = orchestrator
  await orchestrator.trigger('Ubuntu', 'connect')
  const repo = (id: string) => ({
    id,
    path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0
  })
  const readCatalog = () => ({
    repos: [repo('r1'), repo('r2')],
    folderWorkspaces: [],
    projectGroups: []
  })
  registerWslMoveHandlers(
    () => '/nowhere',
    () => true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver is replaced, so only the catalog is read.
    () => ({ readCatalog }) as unknown as WslMoveDriverDeps
  )
  const triesAfter = async (preview: WslMovePreview, repoIds?: string[]) => {
    state.preview = preview
    const request = { distro: 'Ubuntu', ...(repoIds ? { repoIds, folderWorkspaceIds: [] } : {}) }
    await state.handlers.get('wslMove:preview')?.({ sender: { id: 1 } }, request)
    return orchestrator.list()[0]?.failing?.tries
  }
  expect(await triesAfter(ready('Ubuntu'), ['r1'])).toBe(1)
  expect(
    await triesAfter(Object.assign(ready('Ubuntu'), { later: [{ kind: 'repo', id: 'r2' }] }))
  ).toBe(1)
  expect(await triesAfter(ready('Ubuntu'), ['r1', 'r2'])).toBe(0)
  orchestrator.dispose()
})
