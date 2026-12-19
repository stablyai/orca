import { describe, expect, it, vi } from 'vitest'
import { bindPluginHostServices, type PluginRuntimeDelegate } from './plugin-host-service-bindings'
import { getBoundPluginHostMethod } from './plugin-host-method-bindings'

const PAIRED_HOST = 'runtime:gst-server'
const WORKTREE_ID = 'repo-1::/srv/scratch'

function fixture(executionHostId?: string) {
  const callEnvironment = vi.fn(async (_env: string, method: string) =>
    method === 'terminal.list'
      ? { terminals: [{ handle: 'remote-term', title: 'server shell' }] }
      : { send: { handle: 'remote-term', accepted: true } }
  )
  const listTerminals = vi.fn(async () => ({
    terminals: [{ handle: 'local-term', title: 'local shell' }]
  }))
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: WORKTREE_ID,
      path: '/srv/scratch',
      branch: '',
      displayName: 'scratch',
      ...(executionHostId ? { executionHostId } : {})
    }),
    callEnvironment,
    listTerminals,
    sendTerminal: vi.fn(async () => ({ accepted: true })),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
  const services = bindPluginHostServices({ pluginsDataDir: '', delegate })
  const call = async (method: string, params: unknown) => {
    const prepared = getBoundPluginHostMethod(method)?.prepare(params)
    if (!prepared?.ok) {
      throw new Error(`bad params for ${method}`)
    }
    return prepared.execute({
      pluginId: 'p',
      surface: 'worker',
      services,
      scope: { assertActive() {} }
    })
  }
  return { callEnvironment, listTerminals, delegate, call }
}

describe('plugin terminals of a workspace on a paired server', () => {
  it('lists them from the server, not the local runtime', async () => {
    const { call, callEnvironment, listTerminals } = fixture(PAIRED_HOST)
    const result = await call('workspace.readContext', {})
    expect(result?.value).toMatchObject({
      terminals: [{ id: 'remote-term', title: 'server shell' }]
    })
    expect(callEnvironment).toHaveBeenCalledWith(
      'gst-server',
      'terminal.list',
      expect.objectContaining({ worktree: `id:${WORKTREE_ID}` }),
      expect.any(Number)
    )
    expect(listTerminals).not.toHaveBeenCalled()
  })

  it('keeps listing a local workspace from the local runtime', async () => {
    const { call, callEnvironment } = fixture()
    const result = await call('workspace.readContext', {})
    expect(result?.value).toMatchObject({ terminals: [{ id: 'local-term' }] })
    expect(callEnvironment).not.toHaveBeenCalled()
  })

  it('types into a terminal the server lists for the focused workspace', async () => {
    const { call, callEnvironment, delegate } = fixture(PAIRED_HOST)
    await call('terminal.sendText', { terminalId: 'remote-term', text: 'hi', enter: false })
    expect(callEnvironment).toHaveBeenCalledWith(
      'gst-server',
      'terminal.send',
      { terminal: 'remote-term', text: 'hi', enter: false },
      expect.any(Number)
    )
    expect(delegate.sendTerminal).not.toHaveBeenCalled()
  })

  it('refuses a terminal the server does not list for the focused workspace', async () => {
    const { call, callEnvironment } = fixture(PAIRED_HOST)
    await expect(
      call('terminal.sendText', { terminalId: 'other-term', text: 'hi', enter: false })
    ).rejects.toThrow('outside the active worktree')
    expect(callEnvironment).not.toHaveBeenCalledWith(
      expect.anything(),
      'terminal.send',
      expect.anything(),
      expect.anything()
    )
  })
})
