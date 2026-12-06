// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTerminalLinkPtyMouseSuppression } from '../gestures/terminal-link-pty-mouse-suppression'
import {
  getTerminalPathExistsCacheKey,
  writeTerminalPathExistence,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'
import { installFilePathLinkClickFallback, type LinkHandlerDeps } from './terminal-link-handlers'
import { handleTerminalFileLink } from './terminal-file-link-actions'
import { handleOscLink } from '../terminal-osc-link-routing'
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

const FILE = '/repo/src/app.ts'
const cleanups: (() => void)[] = []

beforeEach(() => {
  opened.length = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm's DOM renderer only calls measureText on this context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 10 })
  } as unknown as CanvasRenderingContext2D)
  // 80×24 cells of 10×10 px, so clientX 85 lands on column 9 of row 1, inside the label.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 240))
  // Xterm measures its cell from a 32-glyph span; without a size it sends no mouse reports at all.
  const measured = (size: number) =>
    function (this: HTMLElement): number {
      return this.classList.contains('xterm-char-measure-element') ? size : 0
    }
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(measured(10 * 32))
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(measured(10))
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

/**
 * A TUI with button-event mouse tracking prints an OSC 8 web link whose label is a real file.
 * Discovery armed the modifier press, so the suppression holds its reports back.
 */
async function deferredOscLinkPane() {
  const container = document.createElement('div')
  document.body.append(container)
  const terminal = new Terminal({ cols: 80, rows: 24 })
  terminal.open(container)
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve))
  // Button-event tracking (drags while held) with SGR reports, then the hyperlinked label.
  await write('\x1b[?1002h\x1b[?1006h')
  await write(`see \x1b]8;;https://example.com/\x07${FILE}\x1b]8;;\x07 now\r\n`)
  // A drag past the click slop hands the held press to the TUI.
  let dragged = false
  const suppression = installTerminalLinkPtyMouseSuppression(
    terminal,
    () => false,
    () => false,
    () => !dragged,
    () => true
  )
  const forwarded: string[] = []
  const data = terminal.onData((report) =>
    suppression.handlePtyInput(report, (d) => forwarded.push(d))
  )
  const pathExistsCache: TerminalPathExistsCache = new Map()
  const seed = (absolutePath: string, exists: boolean) =>
    writeTerminalPathExistence(
      pathExistsCache,
      getTerminalPathExistsCacheKey({ absolutePath }),
      exists
    )
  seed(FILE, true)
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
  const fallback = installFilePathLinkClickFallback(1, terminal, deps)
  cleanups.push(() => {
    fallback.dispose()
    data.dispose()
    suppression.dispose()
    terminal.dispose()
    container.remove()
  })
  const screen = terminal.element!.querySelector<HTMLElement>('.xterm-screen')!
  // Xterm offsets reports by computed padding, which happy-dom leaves empty (NaN coordinates).
  for (const element of [terminal.element!, screen]) {
    element.style.padding = '0px'
  }
  const at = { bubbles: true, cancelable: true, button: 0, clientX: 85, clientY: 5 }
  return {
    forwarded,
    /** Cmd/Ctrl-click on the label: the file open wins the release. */
    openFileFromLink: (): MouseEvent => {
      const init = { ...at, ctrlKey: true, buttons: 1 }
      screen.dispatchEvent(new MouseEvent('mousedown', init))
      const release = new MouseEvent('mouseup', { ...init, buttons: 0 })
      screen.dispatchEvent(release)
      // Blur settles the deferral through the same finish as its 0 ms fallback.
      window.dispatchEvent(new Event('blur'))
      return release
    },
    /** Cmd/Ctrl-press on the label, drag within it until the TUI owns the press, then release. */
    dragThenRelease: (): void => {
      const init = { ...at, ctrlKey: true, buttons: 1 }
      screen.dispatchEvent(new MouseEvent('mousedown', init))
      dragged = true
      screen.dispatchEvent(new MouseEvent('mousemove', { ...init, clientX: 95 }))
      screen.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }))
      window.dispatchEvent(new Event('blur'))
    },
    /** A later button-held drag and release elsewhere in the window, outside the terminal. */
    dragOutside: () => {
      const outside = { bubbles: true, cancelable: true, button: 0, clientX: 900, clientY: 300 }
      document.body.dispatchEvent(new MouseEvent('mousemove', { ...outside, buttons: 1 }))
      document.body.dispatchEvent(new MouseEvent('mouseup', { ...outside, buttons: 0 }))
    },
    /** A later ordinary click inside the terminal, which belongs to the TUI. */
    plainClick: () => {
      screen.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }))
      screen.dispatchEvent(new MouseEvent('mouseup', { ...at, buttons: 0 }))
    }
  }
}

describe('a file open that wins a deferred OSC link release (C20-X1)', () => {
  it('opens the file and drops the held press and its release', async () => {
    const pane = await deferredOscLinkPane()
    pane.openFileFromLink()
    expect(opened).toEqual([FILE])
    expect(pane.forwarded).toEqual([])
  })

  it("keeps xterm's own link activations of that release from opening anything else", async () => {
    const pane = await deferredOscLinkPane()
    const release = pane.openFileFromLink()
    expect(release.defaultPrevented).toBe(true)
    // What the Linkifier would run next for the hyperlink and for the printed path.
    expect(
      handleOscLink('https://example.com/', release, { worktreeId: 'w', worktreePath: '/repo' })
    ).toBe(false)
    expect(
      handleTerminalFileLink(FILE, null, null, release, { worktreeId: 'w', worktreePath: '/repo' })
    ).toBe(false)
    expect(opened).toEqual([FILE])
  })

  it('leaves no armed mouse listener that reports a later drag outside the terminal', async () => {
    const pane = await deferredOscLinkPane()
    pane.openFileFromLink()
    pane.dragOutside()
    expect(pane.forwarded).toEqual([])
  })

  it('opens no file once a drag gave the held press to the TUI', async () => {
    const pane = await deferredOscLinkPane()
    pane.dragThenRelease()
    expect(opened).toEqual([])
    expect(pane.forwarded).toEqual(['\x1b[<16;9;1M', '\x1b[<48;10;1M', '\x1b[<16;9;1m'])
  })

  it('forwards a later ordinary click to the TUI unchanged', async () => {
    const pane = await deferredOscLinkPane()
    pane.openFileFromLink()
    pane.plainClick()
    expect(pane.forwarded).toEqual(['\x1b[<0;9;1M', '\x1b[<0;9;1m'])
  })
})
