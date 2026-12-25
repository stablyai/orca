import type * as Records from './renderer-hang-records'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startRendererHangCapture } from './renderer-hang-capture'
import { reportPreviousRendererHangs } from './renderer-hang-records'

type Fixture = {
  path: string
  write: Promise<void>
  cpu?: number
  consent: boolean
  creationTime: number
  crumbs: Record<string, unknown>[]
  contents: object
}
const state = vi.hoisted((): Fixture => ({
  path: '',
  write: Promise.resolve(),
  cpu: 1,
  consent: true,
  creationTime: 10,
  crumbs: [],
  contents: {}
}))
vi.mock('electron', () => ({
  BrowserWindow: class {
    id = 3
    webContents = state.contents
    isDestroyed = () => false
    isVisible = () => true
    isFocused = () => false
  },
  app: {
    on: () => {},
    getAppMetrics: () => [
      { pid: 42, creationTime: state.creationTime, cpu: { cumulativeCPUUsage: state.cpu } }
    ]
  },
  webContents: { fromId: () => state.contents }
}))
vi.mock('../observability', () => ({
  resolveObservabilityConsent: () => ({ localFileEnabled: state.consent })
}))
vi.mock('../observability/tracer', () => ({ hasActiveTraceSink: () => true }))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => state.path
}))
vi.mock('../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: (_: string, data: Record<string, unknown>) =>
    state.crumbs.push(data)
}))
vi.mock('./renderer-hang-records', async (load) => {
  const records = await load<typeof Records>()
  return {
    ...records,
    publishRendererHang: (...args: Parameters<typeof records.publishRendererHang>) =>
      (state.write = records.publishRendererHang(...args))
  }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  state.path = mkdtempSync(join(tmpdir(), 'hang-'))
  state.consent = true
  state.cpu = 1
  state.creationTime = 10
  state.crumbs = []
})
afterEach(async () => {
  await state.write
  vi.unstubAllGlobals()
  vi.useRealTimers()
  rmSync(state.path, { recursive: true, force: true })
})

it.each([
  [10, 2.25, 1250, true],
  [10, 2.25, 1250, false],
  [11, 2.25, undefined, true],
  [10, undefined, undefined, true]
])(
  'only attributes pending CPU and late stacks to the same process (%s, %s, expected %s, consent %s)',
  async (creation, cpu, expected, consent) => {
    const reply = Promise.withResolvers<string>()
    state.contents = {
      id: 7,
      isDestroyed: () => false,
      isDevToolsOpened: () => false,
      mainFrame: { processId: 2, osProcessId: 42, collectJavaScriptCallStack: () => reply.promise }
    }
    const window = new BrowserWindow({ show: false })
    startRendererHangCapture(window)
    await state.write
    state.cpu = cpu
    state.creationTime = creation
    await vi.advanceTimersByTimeAsync(5000)
    await state.write
    expect(state.crumbs[0]).toMatchObject({
      rendererJs_status: 'request-pending',
      rendererJs_visible: true,
      rendererJs_focused: false,
      rendererJs_requestDelayMs: 0
    })
    expect(state.crumbs[0].rendererJs_processCpuMs).toBe(expected)
    if (expected !== undefined) {
      expect(state.crumbs[0].rendererJs_sampleElapsedMs).toBe(5000)
    }
    if (creation === 10) {
      startRendererHangCapture(window)
      await state.write
      await state.write
    }
    state.consent = consent
    reply.resolve('    at resume (app.js:2:4)')
    await reply.promise
    const late = state.crumbs.filter((c) => c.rendererJs_lateReplyMs !== undefined)
    expect(late).toHaveLength(creation === 10 && consent ? 1 : 0)
    if (creation === 10 && consent) {
      expect(late[0]).toMatchObject({
        rendererJs_lateReplyMs: 5000,
        rendererJs0_frame0: 'resume [app.js:2:4]'
      })
      expect(
        JSON.parse(readFileSync(join(state.path, 'renderer-hang.json'), 'utf8')).records[0].status
      ).toBe('process-capture-pending')
    }
  }
)

it('replays a version-one record without process sampling fields', () => {
  writeFileSync(
    join(state.path, 'renderer-hang.json.previous'),
    JSON.stringify({
      version: 1,
      records: [
        {
          id: '2:3:4',
          parentPid: 2,
          windowId: 4,
          detectedAt: 3,
          status: 'request-pending',
          stacks: []
        }
      ]
    })
  )
  reportPreviousRendererHangs(state.path)
  expect(state.crumbs[0]).toMatchObject({ rendererJs_status: 'request-pending' })
  expect(state.crumbs[0]).not.toHaveProperty('rendererJs_processCpuMs')
})
