// @vitest-environment happy-dom
import { Terminal, type ILink } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTerminalLinkPtyMouseSuppression } from '../gestures/terminal-link-pty-mouse-suppression'
import {
  getTerminalPathExistsCacheKey,
  writeTerminalPathExistence,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'
import {
  createFilePathLinkProvider,
  installFilePathLinkClickFallback,
  type LinkHandlerDeps
} from './terminal-link-handlers'
import { handleOscLink } from '../terminal-osc-link-routing'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import type * as FileOpenRouting from './terminal-file-open-routing'
import type * as FilePathMapping from '../../host-files/terminal-file-path-mapping'

const opened = vi.hoisted((): string[] => [])
vi.mock('./terminal-file-open-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof FileOpenRouting>()),
  openDetectedFilePath: (filePath: string) => {
    opened.push(filePath)
  }
}))

// A local workspace: this test's store has no worktree row to resolve the host from.
vi.mock('../../host-files/terminal-file-path-mapping', async (importOriginal) => ({
  ...(await importOriginal<typeof FilePathMapping>()),
  getTerminalFileContext: (worktreeId: string, worktreePath: string) => ({
    target: { kind: 'local' },
    worktreeId,
    worktreePath,
    sourceHostResolved: true
  })
}))

const PRESS = '\x1b[<0;9;1M'
const RELEASE = '\x1b[<0;9;1m'
const FILE = '/repo/src/app.ts'
const cleanups: (() => void)[] = []

beforeEach(() => {
  opened.length = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm's DOM renderer only calls measureText on this context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 10 })
  } as unknown as CanvasRenderingContext2D)
  // 80×24 cells of 10×10 px, so a click at clientX 85 lands on column 9 of row 1.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 240))
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

/** A mouse-reporting TUI pane under None/None: link menus are off, so the action context is null. */
async function mouseReportingPane() {
  const container = document.createElement('div')
  document.body.append(container)
  const terminal = new Terminal({ cols: 80, rows: 24 })
  terminal.open(container)
  await new Promise<void>((resolve) => terminal.write(`see ${FILE} now\r\n`, resolve))
  const element = terminal.element!
  // A press that armed link discovery is held back from the PTY until the gesture settles.
  const suppression = installTerminalLinkPtyMouseSuppression(
    terminal,
    () => false,
    () => false,
    () => true,
    () => true
  )
  const forwarded: string[] = []
  const emit = (data: string) => suppression.handlePtyInput(data, (d) => forwarded.push(d))
  // Xterm reports the press from its element and the release from a document listener.
  const press = () => emit(PRESS)
  const release = () => emit(RELEASE)
  element.addEventListener('mousedown', press)
  document.addEventListener('mouseup', release)
  const pathExistsCache: TerminalPathExistsCache = new Map()
  const seed = (absolutePath: string, exists: boolean) =>
    writeTerminalPathExistence(
      pathExistsCache,
      getTerminalPathExistsCacheKey({ absolutePath }),
      exists
    )
  seed(FILE, true)
  // The host already answered for the longer prose reading, so the click opens without a probe.
  seed(`${FILE} now`, false)
  const deps: LinkHandlerDeps = {
    worktreeId: 'w',
    worktreePath: '/repo',
    startupCwd: '/repo',
    managerRef: { current: null },
    linkProviderDisposablesRef: { current: new Map() },
    pathExistsCache,
    getLinkActionContext: () => null,
    claimPaneMouseGesture: () => suppression.claimAction(),
    claimPaneDirectMouseGesture: () => suppression.claimDirectAction()
  }
  cleanups.push(() => {
    element.removeEventListener('mousedown', press)
    document.removeEventListener('mouseup', release)
    suppression.dispose()
    terminal.dispose()
    container.remove()
  })
  const gesture = (init: MouseEventInit, onRelease?: (event: MouseEvent) => void) => {
    const screen = element.querySelector('.xterm-screen')!
    const options = { bubbles: true, cancelable: true, button: 0, clientX: 85, clientY: 5, ...init }
    screen.dispatchEvent(new MouseEvent('mousedown', options))
    const up = new MouseEvent('mouseup', options)
    if (onRelease) {
      // Xterm activates a hovered link from its own mouseup handler.
      element.addEventListener('mouseup', () => onRelease(up), { once: true })
    }
    screen.dispatchEvent(up)
    // Blur settles the deferral through the same finish as its 0 ms fallback.
    window.dispatchEvent(new Event('blur'))
  }
  return { terminal, deps, forwarded, gesture }
}

// Happy-dom reports a non-Mac user agent, so Ctrl is the link modifier.
const CMD = { ctrlKey: true }

describe('a winning terminal file open claims held PTY mouse reports under None/None (C16 F1)', () => {
  it('capture fallback: one open, zero forwarded reports', async () => {
    const pane = await mouseReportingPane()
    const fallback = installFilePathLinkClickFallback(1, pane.terminal, pane.deps)
    cleanups.push(() => fallback.dispose())
    pane.gesture(CMD)
    expect(opened).toEqual([FILE])
    expect(pane.forwarded).toEqual([])
  })

  it('link provider: one open, zero forwarded reports', async () => {
    const pane = await mouseReportingPane()
    const provider = createFilePathLinkProvider(
      1,
      {
        ...pane.deps,
        managerRef: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pane manager fake: the provider reads only getPanes().
          current: { getPanes: () => [{ id: 1, terminal: pane.terminal }] } as never
        }
      },
      document.createElement('div'),
      ''
    )
    const links = await new Promise<ILink[] | undefined>((resolve) =>
      provider.provideLinks(1, resolve)
    )
    const link = links?.find((candidate) => candidate.text === FILE)
    expect(link).toBeDefined()
    pane.gesture(CMD, (event) => link!.activate(event, link!.text))
    expect(opened).toEqual([FILE])
    expect(pane.forwarded).toEqual([])
  })

  it('replays the held press and release in order when no file wins', async () => {
    const pane = await mouseReportingPane()
    const fallback = installFilePathLinkClickFallback(1, pane.terminal, pane.deps)
    cleanups.push(() => fallback.dispose())
    pane.gesture({ ...CMD, clientX: 5 })
    expect(opened).toEqual([])
    expect(pane.forwarded).toEqual([PRESS, RELEASE])
  })

  it('control: an OSC file link still claims through its HTTP action context', async () => {
    const pane = await mouseReportingPane()
    const claims: boolean[] = []
    pane.gesture(CMD, (event) =>
      handleOscLink(`file://${FILE}`, event, {
        worktreeId: 'w',
        worktreePath: '/repo',
        startupCwd: '/repo',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a context fake: a direct file open reads only claimPtyMouse.
        linkActionContext: {
          claimPtyMouse: () => {
            claims.push(true)
            return pane.deps.claimPaneMouseGesture!(1)
          }
        } as unknown as TerminalLinkActionContext
      })
    )
    expect(claims).toEqual([true])
    expect(opened).toEqual([FILE])
    expect(pane.forwarded).toEqual([])
  })

  it('control: a plain click under None/None opens nothing and reaches the TUI', async () => {
    const pane = await mouseReportingPane()
    const fallback = installFilePathLinkClickFallback(1, pane.terminal, pane.deps)
    cleanups.push(() => fallback.dispose())
    pane.gesture({})
    expect(opened).toEqual([])
    expect(pane.forwarded).toEqual([PRESS, RELEASE])
  })
})
