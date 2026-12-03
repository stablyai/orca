import { expect, it } from 'vitest'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { CLIENT_UI_METHODS } from './client-ui'

it('applies concurrent paired status-bar edits against the current host state', async () => {
  let ui: ReturnType<typeof getDefaultUIState> = {
    ...getDefaultUIState(),
    statusBarItems: ['ports', 'codex']
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getUI: () => ui,
      updateUI: (patch) => {
        ui = { ...ui, ...patch }
      }
    })
  )
  const paired = new RpcDispatcher({
    runtime,
    methods: CLIENT_UI_METHODS,
    callerScope: { kind: 'runtime-paired', grants: [] }
  })
  const update = (id: string, params: unknown) =>
    paired.dispatch({ id, authToken: 'test', method: 'ui.setStatusBarItem', params })

  await expect(
    Promise.all([
      update('add-antigravity', { item: 'antigravity', enabled: true }),
      update('remove-ports', { item: 'ports', enabled: false })
    ])
  ).resolves.toMatchObject([{ ok: true }, { ok: true }])
  await expect(
    update('invalid', { item: 'codex', enabled: false, statusBarItems: [] })
  ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
  expect(ui.statusBarItems).toEqual(['codex', 'antigravity'])
  expect(runtime.getStatus().capabilities).toContain('ui.status-bar-item-update.v1')
})
