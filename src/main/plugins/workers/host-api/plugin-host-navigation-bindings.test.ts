import { describe, expect, it, vi } from 'vitest'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginHostRendererActions } from '../../view/plugin-host-renderer-actions'

function makeServices(overrides?: {
  runtimeRpc?: PluginHostServices['runtimeRpc']
  renderer?: PluginHostRendererActions | null
}): PluginHostServices {
  const renderer: PluginHostRendererActions = {
    openFile: vi.fn(async () => undefined),
    runAction: vi.fn(async () => undefined),
    openFolderWorkspace: vi.fn(async () => undefined),
    revealInSidebar: vi.fn(async () => undefined),
    openBotItem: vi.fn(async () => undefined)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation handlers only touch runtimeRpc and renderer.
  return {
    runtimeRpc:
      overrides?.runtimeRpc ??
      vi.fn(async (method: string) => {
        if (method === 'worktree.activate') {
          return { activated: true, worktreeId: 'repo-1::/work/a' }
        }
        if (method === 'terminal.focus') {
          return { focus: { worktreeId: 'repo-1::/work/term', navigated: true } }
        }
        throw new Error(`unexpected ${method}`)
      }),
    renderer: overrides && 'renderer' in overrides ? overrides.renderer : renderer
  } as unknown as PluginHostServices
}

function call(
  method: string,
  params: unknown,
  services: PluginHostServices,
  auditRecord = vi.fn(async () => undefined),
  signal?: AbortSignal
) {
  return executePluginHostCall({
    pluginId: 'acme.fleet-triage',
    method,
    params,
    surface: 'worker',
    grantedCapabilities: ['workspace:write'],
    services,
    audit: { record: auditRecord },
    ...(signal ? { scope: { assertActive: () => undefined, signal } } : {})
  })
}

describe('workspace.open revealInSidebar', () => {
  it('forwards revealInSidebar for folder workspaces and omits it when not passed', async () => {
    const services = makeServices()

    expect(await call('workspace.open', { workspaceId: 'folder:bot-29' }, services)).toEqual({
      ok: true,
      value: { opened: true }
    })
    expect(services.renderer!.openFolderWorkspace).toHaveBeenLastCalledWith('bot-29', undefined)

    expect(
      await call(
        'workspace.open',
        { workspaceId: 'folder:bot-29', revealInSidebar: true },
        services
      )
    ).toEqual({ ok: true, value: { opened: true } })
    expect(services.renderer!.openFolderWorkspace).toHaveBeenLastCalledWith('bot-29', {
      revealInSidebar: true
    })
  })

  it('reveals a git worktree in the sidebar only when revealInSidebar is true', async () => {
    const services = makeServices()

    expect(await call('workspace.open', { workspaceId: 'identity:wt-1' }, services)).toEqual({
      ok: true,
      value: { opened: true }
    })
    expect(services.renderer!.revealInSidebar).not.toHaveBeenCalled()

    expect(
      await call(
        'workspace.open',
        { workspaceId: 'identity:wt-1', revealInSidebar: false },
        services
      )
    ).toEqual({ ok: true, value: { opened: true } })
    expect(services.renderer!.revealInSidebar).not.toHaveBeenCalled()

    const controller = new AbortController()
    expect(
      await call(
        'workspace.open',
        { workspaceId: 'identity:wt-1', revealInSidebar: true },
        services,
        undefined,
        controller.signal
      )
    ).toEqual({ ok: true, value: { opened: true } })
    expect(services.renderer!.revealInSidebar).toHaveBeenCalledTimes(1)
    expect(services.renderer!.revealInSidebar).toHaveBeenCalledWith(
      'repo-1::/work/a',
      controller.signal
    )
  })
})

describe('terminal.focus revealInSidebar', () => {
  it('reveals the left sidebar only when focused is true and revealInSidebar is true', async () => {
    const services = makeServices()

    expect(await call('terminal.focus', { terminalId: 'term-1' }, services)).toEqual({
      ok: true,
      value: { focused: true }
    })
    expect(services.renderer!.revealInSidebar).not.toHaveBeenCalled()

    const controller = new AbortController()
    expect(
      await call(
        'terminal.focus',
        { terminalId: 'term-1', revealInSidebar: true },
        services,
        undefined,
        controller.signal
      )
    ).toEqual({ ok: true, value: { focused: true } })
    expect(services.renderer!.revealInSidebar).toHaveBeenCalledTimes(1)
    expect(services.renderer!.revealInSidebar).toHaveBeenCalledWith(
      'repo-1::/work/term',
      controller.signal
    )

    const superseded = makeServices({
      runtimeRpc: vi.fn(async () => ({ focus: { navigated: false } }))
    })
    expect(
      await call('terminal.focus', { terminalId: 'term-1', revealInSidebar: true }, superseded)
    ).toEqual({ ok: true, value: { focused: false } })
    expect(superseded.renderer!.revealInSidebar).not.toHaveBeenCalled()
  })
})

describe('commands.run sidebar.revealCurrent', () => {
  it('dispatches sidebar.revealCurrent to the desktop renderer', async () => {
    const services = makeServices()

    expect(await call('commands.run', { action: 'sidebar.revealCurrent' }, services)).toEqual({
      ok: true,
      value: { ran: true }
    })
    expect(services.renderer!.runAction).toHaveBeenCalledWith('sidebar.revealCurrent')
  })
})

describe('botItem.open', () => {
  it('validates target bot and item selectors strictly', async () => {
    const services = makeServices()

    expect(await call('botItem.open', { itemNumber: 29 }, services)).toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
    expect(await call('botItem.open', { workspaceId: 'folder:bot-29' }, services)).toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
    expect(
      await call(
        'botItem.open',
        { workspaceId: 'folder:bot-29', itemNumber: 29, itemUid: 'item-29' },
        services
      )
    ).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(
      await call('botItem.open', { workspaceId: 'folder:bot-29', itemNumber: 0 }, services)
    ).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(services.renderer!.openBotItem).not.toHaveBeenCalled()
  })

  it('delegates to the renderer and records an audit summary', async () => {
    const services = makeServices()
    const auditRecord = vi.fn(async () => undefined)

    const controller = new AbortController()
    expect(
      await call(
        'botItem.open',
        { workspaceId: 'folder:bot-29', itemNumber: 29, revealInSidebar: true },
        services,
        auditRecord,
        controller.signal
      )
    ).toEqual({ ok: true, value: { opened: true } })
    expect(services.renderer!.openBotItem).toHaveBeenCalledWith(
      {
        workspaceId: 'folder:bot-29',
        itemNumber: 29,
        revealInSidebar: true
      },
      controller.signal
    )
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'botItem.open',
        summary: 'workspace=folder:bot-29 item=29',
        outcome: 'ok'
      })
    )
  })

  it('fails with unavailable when no desktop window is bound', async () => {
    const services = makeServices({ renderer: null })

    expect(await call('botItem.open', { botId: 'bot-29', itemUid: 'item-29' }, services)).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'only the Orca desktop app can do this'
    })
  })
})
