import { afterEach, expect, it } from 'vitest'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'

afterEach(() => setPluginHostRendererRequest(null))

it('reports a renderer workspace catalog miss as temporarily unavailable', async () => {
  setPluginHostRendererRequest(async () => ({
    requestId: 'request-1',
    ok: false,
    code: 'workspace_not_found',
    message: 'This window does not list that folder.'
  }))

  await expect(
    getPluginHostRendererActions()!.openWslHostWorkspace('workspace-1', null)
  ).rejects.toMatchObject({ code: 'unavailable' })
})
