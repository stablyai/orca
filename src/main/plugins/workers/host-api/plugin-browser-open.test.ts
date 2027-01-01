import { expect, it } from 'vitest'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { PLUGIN_BROWSER_ACTION_HANDLERS } from './plugin-host-browser-method-bindings'

const TARGET = 'https://github.com/acme/app/pull/7'

type Call = { method: string; params: Record<string, unknown>; plugin: boolean }

type Tab = { browserPageId: string; url: string }

/** What `browser.open` did: the runtime calls it made, and its answer. */
async function open(
  params: Record<string, unknown>,
  tabs: Tab[] = [],
  fail?: { method: string; code: string; message: string }
) {
  const calls: Call[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browser.open reads only runtimeRpc.
  const services = {
    runtimeRpc: async (
      method: string,
      methodParams: Record<string, unknown>,
      options?: { plugin?: unknown }
    ) => {
      calls.push({ method, params: methodParams, plugin: options?.plugin !== undefined })
      if (fail?.method === method) {
        throw Object.assign(new Error(fail.message), { code: fail.code })
      }
      if (method === 'browser.tabList') {
        return { tabs }
      }
      if (method === 'browser.tabCreate') {
        return { browserPageId: 'page-new' }
      }
      if (method === 'browser.tabSwitch') {
        return { switched: 0, browserPageId: methodParams.page }
      }
      throw new Error(`unexpected ${method}`)
    }
  } as unknown as PluginHostServices
  const prepared = PLUGIN_BROWSER_ACTION_HANDLERS['browser.open'].prepare(params)
  if (!prepared.ok) {
    throw new Error(prepared.issue)
  }
  const result = await prepared.execute({
    pluginId: 'p',
    surface: 'worker',
    services,
    scope: UNSCOPED_PLUGIN_HOST_CALL
  })
  return { calls, result }
}

it('opens a new tab with split and focus, as a plugin act rather than an agent command', async () => {
  const { calls, result } = await open({ workspaceId: 'w1', url: TARGET, split: 'right', focus: true })
  expect(result?.value).toEqual({ browserPageId: 'page-new', reused: false })
  expect(calls).toEqual([
    { method: 'browser.tabList', params: { worktree: 'id:w1' }, plugin: false },
    {
      method: 'browser.tabCreate',
      params: {
        url: TARGET,
        worktree: 'id:w1',
        split: 'right',
        activate: true,
        navigation: 'host'
      },
      plugin: true
    }
  ])
})

it('opens a plain tab without split or focus, leaving the window where it is', async () => {
  const { calls, result } = await open({ workspaceId: 'identity:wt2:local:i1', url: TARGET })
  expect(result?.value).toEqual({ browserPageId: 'page-new', reused: false })
  expect(calls[1]).toEqual({
    method: 'browser.tabCreate',
    params: { url: TARGET, worktree: 'identity:wt2:local:i1' },
    plugin: true
  })
})

it('switches to an open tab showing the same URL, whatever its spelling', async () => {
  const { calls, result } = await open(
    { workspaceId: 'w1', url: 'https://GITHUB.com:443/acme/app/pull/7', focus: true },
    [
      { browserPageId: 'page-1', url: TARGET },
      { browserPageId: 'page-2', url: 'https://github.com/acme/app/pull/8' }
    ]
  )
  expect(result?.value).toEqual({ browserPageId: 'page-1', reused: true })
  expect(calls.map((call) => call.method)).toEqual(['browser.tabList', 'browser.tabSwitch'])
  expect(calls[1]).toEqual({
    method: 'browser.tabSwitch',
    params: { page: 'page-1', worktree: 'id:w1', focus: true },
    plugin: true
  })
})

it('switches without focus when focus is absent', async () => {
  const { calls } = await open({ workspaceId: 'w1', url: TARGET }, [
    { browserPageId: 'page-1', url: TARGET }
  ])
  expect(calls[1]).toEqual({
    method: 'browser.tabSwitch',
    params: { page: 'page-1', worktree: 'id:w1' },
    plugin: true
  })
})

it.each(['file:///etc/passwd', 'javascript:alert(1)', 'mailto:dev@example.com', 'about:blank', 'not a url'])(
  'refuses a URL that is not a web page: %s',
  (url) => {
    const prepared = PLUGIN_BROWSER_ACTION_HANDLERS['browser.open'].prepare({
      workspaceId: 'w1',
      url
    })
    expect(prepared).toMatchObject({ ok: false, issue: expect.stringContaining('http:') })
  }
)

it('refuses unknown params', () => {
  const prepared = PLUGIN_BROWSER_ACTION_HANDLERS['browser.open'].prepare({
    workspaceId: 'w1',
    url: TARGET,
    reuse: true
  })
  expect(prepared.ok).toBe(false)
})

it('reports a browser setting that turns browser use off', async () => {
  await expect(
    open({ workspaceId: 'w1', url: TARGET }, [], {
      method: 'browser.tabCreate',
      code: 'browser_use_disabled',
      message: 'Agent Browser Use is turned off in Settings > Browser.'
    })
  ).rejects.toMatchObject({ code: 'action_failed', message: 'Browser Use is turned off in Orca' })
})

it('reports a tab that closed before the switch', async () => {
  await expect(
    open({ workspaceId: 'w1', url: TARGET }, [{ browserPageId: 'page-1', url: TARGET }], {
      method: 'browser.tabSwitch',
      code: 'browser_tab_not_found',
      message: 'Browser page page-1 out of range (0-0)'
    })
  ).rejects.toMatchObject({
    code: 'action_failed',
    message: 'the browser tab is no longer open'
  })
})

it('serializes opens per workspace so two racing calls share one tab', async () => {
  const tabs: Tab[] = []
  const calls: string[] = []
  let created = 0
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browser.open reads only runtimeRpc.
  const services = {
    runtimeRpc: async (method: string, methodParams: Record<string, unknown>) => {
      calls.push(method)
      if (method === 'browser.tabList') {
        await tick()
        return { tabs: tabs.map((tab) => ({ ...tab })) }
      }
      if (method === 'browser.tabCreate') {
        await tick()
        created += 1
        const tab = { browserPageId: `page-${created}`, url: String(methodParams.url) }
        tabs.push(tab)
        return { browserPageId: tab.browserPageId }
      }
      if (method === 'browser.tabSwitch') {
        return { switched: 0, browserPageId: methodParams.page }
      }
      throw new Error(`unexpected ${method}`)
    }
  } as unknown as PluginHostServices
  const runOpen = async (workspaceId: string) => {
    const prepared = PLUGIN_BROWSER_ACTION_HANDLERS['browser.open'].prepare({
      workspaceId,
      url: TARGET
    })
    if (!prepared.ok) {
      throw new Error(prepared.issue)
    }
    return (
      await prepared.execute({
        pluginId: 'p',
        surface: 'worker',
        services,
        scope: UNSCOPED_PLUGIN_HOST_CALL
      })
    )?.value
  }
  const results = await Promise.all([runOpen('w1'), runOpen('w1')])
  expect(created).toBe(1)
  expect(results).toEqual([
    { browserPageId: 'page-1', reused: false },
    { browserPageId: 'page-1', reused: true }
  ])
  expect(calls).toEqual(['browser.tabList', 'browser.tabCreate', 'browser.tabList', 'browser.tabSwitch'])
})
