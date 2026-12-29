import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import { AgentBrowserElementCommands } from '../../../browser/agent-browser/commands/agent-browser-element-commands'
import { BrowserError } from '../../../browser/browser-error'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { BROWSER_CORE_METHODS } from '../../rpc/methods/browser/browser-core'
import { STATUS_METHODS } from '../../rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { RuntimeBrowserCommands } from '../commands/browser-commands'
import { setRuntimeBrowserCommandsFactory } from '../installation/runtime-browser-commands-factory'

vi.mock('electron', () => ({
  webContents: {
    fromId: (id: number) => ({
      id,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => 'https://shop.example/cart'
    })
  }
}))

const CLICK_ID = '3f2b8c1e-6d4a-4b7e-9a51-0c9d8e7f6a5b'
const PAGE_URL = 'https://shop.example/cart?session=secret-query#secret-fragment'
const PAID_URL = 'https://shop.example/paid?receipt=secret-query'

type Orca = { db: OrchestrationDb; runtime: OrcaRuntimeService; server: OrcaRuntimeRpcServer }

let dir: string
let opened: Orca[]
/** Stands in for the agent-browser helper: each call is one real click on the page. */
let helperClicks: { finish: () => void; fail: (error: Error) => void }[]
/** Later clicks answer at once, so a wrongly repeated one is counted instead of hanging. */
let heldClicks: number
let pageUrl: string
let runCommand: <T>(execute: () => Promise<T>) => Promise<T>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-click-receipt-'))
  opened = []
  helperClicks = []
  heldClicks = 1
  pageUrl = PAGE_URL
  runCommand = (execute) => execute()
  setRuntimeBrowserCommandsFactory((host) => new RuntimeBrowserCommands(host))
})

afterEach(async () => {
  for (const { db, server } of opened) {
    await server.stop()
    db.close()
  }
  setRuntimeBrowserCommandsFactory(null)
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function fakeBridge(): AgentBrowserBridge {
  const executor = {
    getWebContents: () => ({ getURL: () => pageUrl }),
    execAgentBrowser: () =>
      new Promise((resolve, reject) => {
        helperClicks.push({
          finish: () => {
            pageUrl = PAID_URL
            resolve({
              clicked: '@e1',
              effects: {
                settled: true,
                url: PAID_URL,
                page: { lines: ['secret page text'], removedLines: 0, full: true, truncated: false }
              }
            })
          },
          fail: reject
        })
        if (helperClicks.length > heldClicks) {
          helperClicks.at(-1)?.finish()
        }
      }),
    enqueuePageAction: (
      _worktree: string | undefined,
      _page: string | undefined,
      execute: (session: string, target: { webContentsId: number }) => Promise<unknown>
    ) => runCommand(() => execute('session', { webContentsId: 7 }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the click path reads only the executor members faked here.
  const elements = new AgentBrowserElementCommands(executor as never, {} as never, {} as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browserClick reads only these bridge members.
  return {
    click: elements.click.bind(elements),
    getRegisteredTabs: () => [],
    getRegisteredPageWebContentsId: () => 7,
    getActivePageId: () => 'page-1',
    getPageInfo: () => ({ browserPageId: 'page-1', url: pageUrl, title: '' })
  } as unknown as AgentBrowserBridge
}

async function serve(runtime: OrcaRuntimeService): Promise<OrcaRuntimeRpcServer> {
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: dir,
    methods: [...STATUS_METHODS, ...BROWSER_CORE_METHODS]
  })
  await server.start()
  return server
}

async function startOrca(): Promise<Orca> {
  const db = new OrchestrationDb(join(dir, 'receipts.db'))
  const runtime = new OrcaRuntimeService(null)
  runtime.parts.crew.setOrchestrationDb(db)
  runtime.parts.browser.setAgentBrowserBridge(fakeBridge())
  const orca = { db, runtime, server: await serve(runtime) }
  opened.push(orca)
  return orca
}

async function cli(terminal: string, ...args: string[]) {
  for (const name of ['AGENT_SESSION_ID', 'PANE_KEY', 'PAIRING_CODE', 'REMOTE_PAIRING']) {
    vi.stubEnv(`ORCA_${name}`, '')
  }
  for (const name of ['ID', 'INCARNATION', 'PROFILE_PATH']) {
    vi.stubEnv(`ORCA_RUNTIME_SOURCE_${name}`, '')
  }
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', dir)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', terminal)
  const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
  const seen = logs.mock.calls.length
  const cliPath = '../../../../cli/index'
  const { main } = await import(cliPath)
  await main(['browser', ...args, '--json'])
  process.exitCode = 0
  const output: unknown = logs.mock.calls.slice(seen).at(-1)?.[0]
  return typeof output === 'string' ? JSON.parse(output) : undefined
}

const click = (id = CLICK_ID, element = '@e1') =>
  cli('term_a', 'click', '--page', 'page-1', '--element', element, '--request-id', id)
const lookUp = (terminal = 'term_a') => cli(terminal, 'click-receipt', '--request-id', CLICK_ID)
const helperStarted = (count: number) =>
  vi.waitFor(() => expect(helperClicks).toHaveLength(count), { timeout: 3_000 })

it('finds a delivered click whose reply was lost, without storing page text or queries', async () => {
  const orca = await startOrca()
  const reply = click()
  await helperStarted(1)
  await orca.server.stop()
  const lost = await reply
  expect(lost.ok).toBe(false)
  expect(lost.error.message).toContain(CLICK_ID)
  expect(lost.error.data.requestId).toBe(CLICK_ID)

  orca.server = await serve(orca.runtime)
  expect((await lookUp()).result).toMatchObject({ outcome: 'unknown', running: true })
  helperClicks[0].finish()
  await vi.waitFor(async () => expect((await lookUp()).result.running).toBe(false))
  expect((await lookUp()).result).toMatchObject({
    requestId: CLICK_ID,
    outcome: 'delivered',
    recorded: true,
    urlBefore: 'https://shop.example/cart',
    urlAfter: 'https://shop.example/paid',
    pageChanged: true
  })
  expect(JSON.stringify(orca.db.db.prepare('SELECT * FROM mutation_receipts').all())).not.toMatch(
    /secret|@e1/
  )
})

it('clicks once for a repeated ID, while the click runs and after it', async () => {
  await startOrca()
  const first = click()
  await helperStarted(1)
  const joined = click()
  // The second request must be on the host before the first finishes, or it would only test a replay.
  await cli('term_a', 'click-receipt', '--request-id', CLICK_ID.replace('3f', '4f'))
  helperClicks[0].finish()
  expect((await first).result.receipt).toMatchObject({ outcome: 'delivered', replayed: false })
  expect((await joined).result.receipt).toMatchObject({ outcome: 'delivered', replayed: true })

  const upperCase = await click(CLICK_ID.toUpperCase())
  expect(upperCase.result.receipt).toMatchObject({ outcome: 'delivered', replayed: true })
  const otherElement = await click(CLICK_ID, '@e2')
  expect(otherElement.error.code).toBe('request_mismatch')
  expect(helperClicks).toHaveLength(1)
})

it('answers unknown after Orca restarts mid-click, and never repeats the click', async () => {
  const crashed = await startOrca()
  const reply = click()
  await helperStarted(1)
  await crashed.server.stop()
  await reply

  await startOrca()
  expect((await lookUp()).result).toMatchObject({
    outcome: 'unknown',
    recorded: true,
    running: false,
    urlBefore: 'https://shop.example/cart',
    urlAfter: null
  })
  expect((await click()).error.code).toBe('browser_click_outcome_unknown')
  expect(helperClicks).toHaveLength(1)
})

it('keeps a receipt from another caller', async () => {
  await startOrca()
  const reply = click()
  await helperStarted(1)
  helperClicks[0].finish()
  await reply
  expect((await lookUp('term_a')).result.outcome).toBe('delivered')
  expect((await lookUp('term_b')).result).toMatchObject({
    outcome: 'unknown',
    recorded: false,
    recordedAt: null,
    urlBefore: null,
    urlAfter: null,
    pageChanged: null
  })
})

it('says not_delivered only when the click can no longer be sent', async () => {
  await startOrca()
  heldClicks = 0
  let runLate: (() => Promise<unknown>) | undefined
  runCommand = (execute) => {
    runLate = execute
    return Promise.reject(new BrowserError('browser_dialog_opened', 'The command did not run.'))
  }
  expect((await click()).error.code).toBe('browser_dialog_opened')
  expect((await lookUp()).result).toMatchObject({ outcome: 'not_delivered', recorded: true })
  await expect(runLate?.()).rejects.toMatchObject({ code: 'browser_click_withdrawn' })
  expect(helperClicks).toHaveLength(0)
  expect((await click()).error.code).toBe('browser_click_not_delivered')
})

it('answers unknown when the helper fails after it was given the click', async () => {
  await startOrca()
  const reply = click()
  await helperStarted(1)
  helperClicks[0].fail(new BrowserError('browser_error', 'Browser command timed out'))
  expect((await reply).error.code).toBe('browser_error')
  expect((await lookUp()).result).toMatchObject({ outcome: 'unknown', recorded: true })
})
