const METHODS = ['workspace.list', 'workspace.readContext', 'workspace.open', 'editor.open']
export default async function activate(orcaApi) {
  orcaApi.panels.handle('call', async ({ method, params } = {}) => {
    if (!METHODS.includes(method)) return { error: 'not allowed ' + method }
    const t = Date.now()
    try { return { ok: await orcaApi.host.call(method, params ?? {}), ms: Date.now() - t } } catch (e) { return { error: String(e?.message ?? e).slice(0, 600), code: e?.code ?? null, ms: Date.now() - t } }
  })
  orcaApi.commands.register('noop', async () => 'ok')
}
