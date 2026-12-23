import { describe, expect, it, vi } from 'vitest'
import type { PluginSurface } from '../../../../shared/plugins/frames/plugin-protocol'
import { getBoundPluginHostMethod } from './plugin-host-method-bindings'
import { bindPluginHostServices, type PluginRuntimeDelegate } from './plugin-host-service-bindings'

const MAIN_WEB_CONTENTS = 5
const WINDOW_B_WEB_CONTENTS = 7

function delegate(): PluginRuntimeDelegate & { listTerminals: ReturnType<typeof vi.fn> } {
  return {
    resolveActiveWorktreeContext: async (windowKey) => ({
      worktreeId: windowKey === 'window-b' ? 'wt-b' : 'wt-a',
      path: '/repos/demo',
      branch: 'main',
      displayName: windowKey === 'window-b' ? 'B' : 'A'
    }),
    frameWindowOf: (webContentsId) => (webContentsId === WINDOW_B_WEB_CONTENTS ? 'window-b' : null),
    listTerminals: vi.fn(async () => ({ terminals: [] })),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
}

async function call(
  method: string,
  surface: PluginSurface,
  runtime: PluginRuntimeDelegate,
  callerWebContentsId?: number
): Promise<unknown> {
  const prepared = getBoundPluginHostMethod(method)?.prepare(undefined)
  if (!prepared?.ok) {
    throw new Error(`${method} did not prepare`)
  }
  const result = await prepared.execute({
    pluginId: 'samples.demo',
    surface,
    services: bindPluginHostServices({ delegate: runtime, pluginsDataDir: '' }),
    scope: {
      assertActive: () => {},
      ...(callerWebContentsId === undefined ? {} : { callerWebContentsId })
    }
  })
  return result?.value
}

describe('workspace.readContext', () => {
  it('answers a panel with the workspace its own window shows', async () => {
    const runtime = delegate()
    expect(await call('workspace.readContext', 'panel', runtime, WINDOW_B_WEB_CONTENTS)).toEqual({
      branch: 'main',
      displayName: 'B',
      terminals: []
    })
    expect(runtime.listTerminals).toHaveBeenCalledWith('id:wt-b', expect.any(Number), {
      includeVisualLayouts: false
    })
  })

  it("keeps the main window's focus for main's frames and for workers", async () => {
    const runtime = delegate()
    expect(await call('workspace.readContext', 'editor', runtime, MAIN_WEB_CONTENTS)).toMatchObject(
      { displayName: 'A' }
    )
    expect(await call('workspace.readContext', 'worker', runtime)).toMatchObject({
      displayName: 'A'
    })
  })
})

describe('agents.list', () => {
  it("lists the agents of the calling panel's window", async () => {
    const runtime = delegate()
    expect(await call('agents.list', 'panel', runtime, WINDOW_B_WEB_CONTENTS)).toEqual({
      agents: []
    })
    expect(runtime.listTerminals).toHaveBeenCalledWith('id:wt-b', expect.any(Number), {
      includeVisualLayouts: false
    })
  })
})
