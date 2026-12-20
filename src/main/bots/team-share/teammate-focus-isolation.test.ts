// No one's act moves anyone else's selected tab or window: each create and open path a person has on a
// shared list (a worker workspace's, the owner's own Home), run by a teammate, leaves the host's
// selection, every other device's pick and the owner's window as they were. Through the real
// dispatcher, runtime, chat host and store; only the window, terminals and page hosts are stand-ins.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { DESKTOP_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import {
  hostPagesOnTheCallersComputer,
  servePagesHeadless
} from './teammate-browser-pages.test-support'

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

type Rig = Awaited<ReturnType<typeof rig>>
type Call = { name: string; args: unknown[] }

// What moves a window: a workspace switch, a focus, or a tab shown in front.
function movesWindow({ name, args }: Call): boolean {
  if (
    ['activateWorktree', 'focusTerminal', 'focusEditorTab', 'revealTerminalPane'].includes(name)
  ) {
    return true
  }
  const opts = JSON.stringify(args)
  // A window split focuses its new pane unless told not to.
  if (name === 'splitTerminal') {
    return !opts.includes('"activate":false')
  }
  return (
    ['revealTerminalSession', 'createTerminal', 'openFile', 'openDiff', 'revealEditorTab'].includes(
      name
    ) && /"(activate|focus)":true|"presentation":"focused"|"navigation":"(host|all)"/.test(opts)
  )
}

/** The host's window, recording every call with its arguments. */
function windowProbe(r: Rig) {
  const calls: Call[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy answers every method name.
  const notifier = new Proxy({} as RuntimeNotifier, {
    get: (_target, name) =>
      typeof name === 'string' && name !== 'then'
        ? (...args: unknown[]) => void calls.push({ name, args })
        : undefined,
    has: (_target, name) => typeof name === 'string' && name !== 'then'
  })
  r.runtime.setNotifier(notifier)
  return { moves: () => calls.filter(movesWindow), close: () => r.runtime.setNotifier(null) }
}

/** What each other person's screen shows in `workspace`: the host's selection, its active page and
 *  each device's selection. */
async function othersSelection(r: Rig, workspace: string, devices: readonly string[]) {
  // The tab each screen shows, and the pane focused in it.
  const shownOf = (list: {
    activeTabId: string | null
    tabs: { id: string; isActive?: unknown }[]
  }) => [list.activeTabId, list.tabs.filter((tab) => tab.isActive === true).map((tab) => tab.id)]
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const activeIds = (list: readonly { browserPageId: string; active: boolean }[]) =>
    list.filter((page) => page.active).map((page) => page.browserPageId)
  const shown: Record<string, unknown> = {
    host: shownOf(await r.runtime.listMobileSessionTabs(workspace)),
    // The page the host's window and its pageless commands take as active, there and overall.
    hostPages: [activeIds(pages.pagesOf(workspace)), activeIds(pages.pagesOf())]
  }
  for (const device of devices) {
    shown[device] = shownOf(await r.list(device, `id:${workspace}`))
  }
  return JSON.stringify(shown)
}

const ACTS: Record<
  string,
  (r: Rig, worktree: string, owners: { terminal: string }) => Promise<unknown>
> = {
  'a split of the owner’s terminal': (r, _worktree, owners) =>
    r.call('mate-desk', 'terminal.split', { terminal: owners.terminal }),
  'a terminal': (r, worktree) => r.call('mate-desk', 'session.tabs.createTerminal', { worktree }),
  'a terminal by handle': (r, worktree) => r.call('mate-desk', 'terminal.create', { worktree }),
  'a chat': (r, worktree) => r.create('mate-desk', worktree),
  'a launched chat': (r, worktree) =>
    r.call('mate-desk', 'agent.launch', {
      agent: 'codex',
      target: { kind: 'existing', worktree },
      surface: 'chat',
      operationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`
    }),
  'a file tab': (r, worktree) =>
    r.call('mate-desk', 'session.tabs.openFile', { worktree, relativePath: 'notes/plan.md' }),
  'a file': (r, worktree) =>
    r.call('mate-desk', 'files.open', { worktree, relativePath: 'notes/plan.md' }),
  'a page': (r, worktree) =>
    r.call('mate-desk', 'browser.tabCreate', {
      worktree,
      url: 'about:blank',
      activate: true,
      navigation: 'caller',
      placement: { kind: 'client', browserHostClientId: 'mate-desk-host' }
    }),
  'a tab they pick': (r, worktree) =>
    r.call('mate-desk', 'session.tabs.activate', {
      worktree,
      tabId: `agent-session:${O}`,
      navigation: 'caller'
    }),
  'a chat they reveal': (r) =>
    r.call('mate-desk', 'agentSession.reveal', { sessionId: O, navigation: 'caller' })
}

for (const [act, run] of Object.entries(ACTS)) {
  it(`moves no one else’s tab or window when a teammate opens ${act} in a worker workspace`, async () => {
    servePagesHeadless()
    const r = await rig({ home: 'other' })
    startTerminalsOnTheHost(r)
    hostPagesOnTheCallersComputer(r)
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/plan.md'), '# Plan\n')
    // The owner and Other each look at a tab of the workspace; the host's window at the owner's chat.
    const owners = await openTerminal(r, 'owner-desk')
    await r.call('owner-desk', 'session.tabs.activate', {
      worktree: `id:${r.workspace}`,
      tabId: owners.id,
      navigation: 'caller'
    })
    await r.reveal('other-desk', O)
    await chatTabCommandsSettled()
    const devices = ['owner-desk', 'owner-phone', 'other-desk']
    const before = await othersSelection(r, r.workspace, devices)
    const window = windowProbe(r)
    try {
      await run(r, `id:${r.workspace}`, owners)
      await chatTabCommandsSettled()
      expect(window.moves()).toEqual([])
      expect(await othersSelection(r, r.workspace, devices)).toBe(before)
    } finally {
      window.close()
    }
  })
}

it('keeps a teammate’s screen in a worker workspace where it was when the owner moves the host’s selection', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const worktree = `id:${r.workspace}`
  const first = await openTerminal(r, 'owner-desk')
  // Other's computer has the workspace open, and has picked nothing there.
  const others = (await r.list('other-desk', worktree)).activeTabId
  const second = await openTerminal(r, 'owner-desk')
  await r.call('owner-desk', 'session.tabs.activate', {
    worktree,
    tabId: first.id === others ? second.id : first.id,
    navigation: 'host'
  })
  await chatTabCommandsSettled()

  expect((await r.runtime.listMobileSessionTabs(r.workspace)).activeTabId).not.toBe(others)
  expect((await r.list('other-desk', worktree)).activeTabId).toBe(others)
})

it('keeps a teammate’s screen in their own Home where it was when the owner acts in their list', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes/plan.md'), '# Plan\n')
  // Mate's phone opened a tab; their desk has picked nothing, so it shows what their list selects.
  await openTerminal(r, 'mate-phone')
  await chatTabCommandsSettled()
  const worktree = `id:${r.workspace}`
  const mates = (await r.list('mate-desk', worktree)).activeTabId
  expect(mates).not.toBeNull()
  const desktop = new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const send = async (method: string, params: unknown) =>
    expect(
      await desktop.dispatch(
        { id: `${method}-${randomUUID()}`, authToken: 'desktop-ipc', method, params },
        {
          clientId: 'desktop-renderer',
          caller: DESKTOP_RPC_CALLER,
          clientKind: 'runtime',
          connectionId: 'desktop-renderer',
          clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
        }
      )
    ).toMatchObject({ ok: true })
  const window = windowProbe(r)
  try {
    const person = { accountId: TEAMMATE.accountId }
    await send('session.tabs.createTerminal', { worktree, person })
    await chatTabCommandsSettled()
    expect((await r.list('mate-desk', worktree)).activeTabId).toBe(mates)
    await send('session.tabs.openFile', { worktree, person, relativePath: 'notes/plan.md' })
    await chatTabCommandsSettled()
    expect(window.moves()).toEqual([])
    expect((await r.list('mate-desk', worktree)).activeTabId).toBe(mates)
  } finally {
    window.close()
  }
})
