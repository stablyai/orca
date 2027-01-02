import { afterEach, expect, it, vi } from 'vitest'
import type { PluginViewOpenResult } from '#shared/plugins/view/plugin-view-replies'
import type { RuntimeClient } from '../../runtime/client'
import { PLUGIN_VIEW_HANDLERS } from './plugin-view'

afterEach(() => {
  vi.restoreAllMocks()
})

async function runPluginOpen(result: PluginViewOpenResult): Promise<string> {
  const written: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    written.push(String(chunk))
    return true
  })
  const call = () => Promise.resolve({ ok: true, result })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: plugin open only calls client.call.
  const client = { call } as unknown as RuntimeClient
  await PLUGIN_VIEW_HANDLERS['plugin open']!({
    flags: new Map<string, string | boolean>([['plugin', result.pluginKey]]),
    client,
    cwd: '/',
    json: false
  })
  return written.join('')
}

it('reports full-page panels as full pages and sidebar panels in the right sidebar', async () => {
  expect(
    await runPluginOpen({
      pluginKey: 'acme.board',
      kind: 'panel',
      panelId: 'home',
      title: 'Board',
      placement: 'page'
    })
  ).toBe('Showing Board (acme.board/home) as a full page in Orca.\n')

  expect(
    await runPluginOpen({
      pluginKey: 'acme.board',
      kind: 'panel',
      panelId: 'stats',
      title: 'Stats'
    })
  ).toBe("Showing Stats (acme.board/stats) in Orca's right sidebar.\n")
})
