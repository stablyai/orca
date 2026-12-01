import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

const { handlers, configReads } = vi.hoisted(() => {
  const paths: string[] = []
  return {
    handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    configReads: { paths }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFile(...args)
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFileSync(...args)
    }
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener)
    }
  }
}))

vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordCoalescedDurableCrashBreadcrumb: () => {}
}))

const { registerLazyIpcHandleGroup } = await import('../lazy-ipc-handle-group')
const { registerCopilotAccountHandlers } = await import('./copilot-accounts')
const { isCopilotSettingsSurfaceOpen } =
  await import('../../providers/accounts/provider-usage-policy')

const OPEN = 'copilotAccounts:openSettingsSurface'
const CLOSE = 'copilotAccounts:closeSettingsSurface'
const STATUS = 'copilotAccounts:getStatus'
const LIFETIME_EVENTS = [
  'destroyed',
  'render-process-gone',
  'did-navigate',
  'did-fail-load',
  'dom-ready'
] as const

registerLazyIpcHandleGroup([STATUS, OPEN, CLOSE], async (ipc) => {
  registerCopilotAccountHandlers(ipc)
})

class FakeMainFrame {
  token: string | null = 'doc-1'
  get frameToken(): string {
    if (this.token === null) {
      throw new Error('Render frame was disposed before WebFrameMain could be accessed')
    }
    return this.token
  }
}

function fakeWindow(id: number) {
  const frame = new FakeMainFrame()
  let destroyed = false
  const sender = Object.assign(new EventEmitter(), {
    id,
    mainFrame: frame,
    isDestroyed: () => destroyed,
    isCrashed: () => frame.token === null,
    send: () => {}
  })
  return {
    frame,
    sender,
    markDestroyed: () => {
      destroyed = true
    },
    destroy: () => {
      destroyed = true
      sender.emit('destroyed')
    },
    event: (): IpcMainInvokeEvent => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the endpoint reads only the members modeled here.
      return { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent
    }
  }
}

function listenerCount(sender: EventEmitter): number {
  return LIFETIME_EVENTS.reduce((total, event) => total + sender.listenerCount(event), 0)
}

async function invoke(channel: string, event: unknown, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`missing ${channel}`)
  }
  return handler(event, ...args)
}

async function withCopilotHomes(run: (paths: { home: string }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'copilot-ipc-'))
  const home = join(root, 'home')
  const cache = join(root, 'cache')
  await mkdir(home)
  await mkdir(cache)
  const previousHome = process.env.COPILOT_HOME
  const previousCache = process.env.COPILOT_CACHE_HOME
  process.env.COPILOT_HOME = home
  process.env.COPILOT_CACHE_HOME = cache
  try {
    await run({ home })
  } finally {
    if (previousHome === undefined) {
      delete process.env.COPILOT_HOME
    } else {
      process.env.COPILOT_HOME = previousHome
    }
    if (previousCache === undefined) {
      delete process.env.COPILOT_CACHE_HOME
    } else {
      process.env.COPILOT_CACHE_HOME = previousCache
    }
    await rm(root, { recursive: true, force: true })
  }
}

it('releases the settings surface when the renderer is destroyed without close', async () => {
  const window = fakeWindow(1)
  try {
    await invoke(OPEN, window.event())
    expect(isCopilotSettingsSurfaceOpen()).toBe(true)
    window.destroy()
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
    expect(listenerCount(window.sender)).toBe(0)
  } finally {
    window.destroy()
  }
})

it('releases the settings surface when the document is replaced without close', async () => {
  const navigated = fakeWindow(1)
  const replaced = fakeWindow(2)
  try {
    await invoke(OPEN, navigated.event())
    navigated.sender.emit('did-navigate')
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
    expect(listenerCount(navigated.sender)).toBe(0)

    const id = await invoke(OPEN, replaced.event())
    replaced.sender.emit('did-fail-load')
    replaced.sender.emit('dom-ready')
    expect(isCopilotSettingsSurfaceOpen()).toBe(true)
    replaced.frame.token = 'error-page'
    await invoke(CLOSE, replaced.event(), id)
    expect(isCopilotSettingsSurfaceOpen()).toBe(true)
    replaced.sender.emit('did-fail-load')
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
    expect(listenerCount(replaced.sender)).toBe(0)
  } finally {
    navigated.destroy()
    replaced.destroy()
  }
})

it('does not let another renderer close or destroy this settings surface', async () => {
  const owner = fakeWindow(1)
  const other = fakeWindow(2)
  try {
    const id = await invoke(OPEN, owner.event())
    await invoke(CLOSE, other.event(), id)
    other.destroy()
    expect(isCopilotSettingsSurfaceOpen()).toBe(true)
    await invoke(CLOSE, owner.event(), id)
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
    owner.destroy()
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
  } finally {
    owner.destroy()
    other.destroy()
  }
})

it('does not retain a settings surface for a renderer that is already gone', async () => {
  const window = fakeWindow(1)
  try {
    window.markDestroyed()
    await invoke(OPEN, window.event())
    expect(isCopilotSettingsSurfaceOpen()).toBe(false)
    expect(listenerCount(window.sender)).toBe(0)
  } finally {
    window.destroy()
  }
})

it('does not open config.json and reports the account unconfirmed', async () => {
  await withCopilotHomes(async ({ home }) => {
    configReads.paths.length = 0
    const unconfirmed = {
      signedIn: false,
      login: null,
      planType: null,
      error: null,
      configRead: 'unconfirmed'
    }
    await mkdir(join(home, 'config.json'))
    const directory = await invoke(STATUS, fakeWindow(1).event())
    await rm(join(home, 'config.json'), { recursive: true, force: true })
    const missing = await invoke(STATUS, fakeWindow(2).event())
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({ fixtureMarker: 'fixture-marker', lastLoggedInUser: { login: 'cli-user' } }),
      'utf8'
    )
    const marked = await invoke(STATUS, fakeWindow(3).event())
    const target = join(home, 'config.json')
    expect(directory).toEqual(unconfirmed)
    expect(missing).toEqual(unconfirmed)
    expect(marked).toEqual(unconfirmed)
    expect(JSON.stringify(marked)).not.toContain('fixture-marker')
    expect(configReads.paths.filter((path) => path === target)).toEqual([])
  })
})
