// @vitest-environment happy-dom
import { Terminal, type ILink } from '@xterm/xterm'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePrimarySelectionPaste } from '@/hooks/clipboard/primary-selection/usePrimarySelectionPaste'
import { handleTerminalFileLink } from './files/terminal-file-link-actions'
import { handleOscLink } from './terminal-osc-link-routing'
import { createTerminalHandleLinkProvider } from './handles/terminal-handle-links'
import type { TerminalLinkActionContext } from './terminal-link-action-request'
import type { TerminalLinkClickBehavior } from './gestures/terminal-link-click-behavior'
import type * as FileOpenRouting from './files/terminal-file-open-routing'
import type * as FilePathMapping from '../host-files/terminal-file-path-mapping'

const opened = vi.hoisted((): string[] => [])
vi.mock('./files/terminal-file-open-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof FileOpenRouting>()),
  openDetectedFilePath: (filePath: string) => {
    opened.push(filePath)
  }
}))
// A local workspace: this test's store has no worktree row to resolve the host from.
vi.mock('../host-files/terminal-file-path-mapping', async (importOriginal) => ({
  ...(await importOriginal<typeof FilePathMapping>()),
  getTerminalFileContext: (worktreeId: string, worktreePath: string) => ({
    target: { kind: 'local' },
    worktreeId,
    worktreePath,
    sourceHostResolved: true
  })
}))

const FILE = '/repo/src/app.ts'
const HANDLE = 'term_abc123'
const DEPS = { worktreeId: 'w', worktreePath: '/repo' }
const cleanups: (() => void)[] = []

beforeEach(() => {
  opened.length = 0
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)')
  // Linux with middle-click paste turned off: every middle-button release is preventDefault'ed.
  cleanups.push(renderHook(() => usePrimarySelectionPaste(false)).unmount)
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

function actionContext(middleClickBehavior: TerminalLinkClickBehavior) {
  const requests: string[] = []
  const focused: string[] = []
  const context: TerminalLinkActionContext = {
    paneId: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pointer-gesture fake: the chooser path calls only canRequestAction.
    pointerGesture: {
      canRequestAction: () => true
    } as unknown as TerminalLinkActionContext['pointerGesture'],
    claimPtyMouse: () => true,
    claimDirectPtyMouse: () => true,
    request: (request) => requests.push(request.destination),
    focusTerminal: () => focused.push('terminal'),
    middleClickBehavior
  }
  return { context, requests, focused }
}

/** A middle-button release over the link, run through the link handler as xterm's Linkifier does. */
function middleClick<T>(activate: (event: MouseEvent) => T): { result: T; release: MouseEvent } {
  const screen = document.createElement('div')
  document.body.append(screen)
  cleanups.push(() => screen.remove())
  let result: T | undefined
  screen.addEventListener('mouseup', (event) => {
    result = activate(event)
  })
  const release = new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 1 })
  screen.dispatchEvent(release)
  return { result: result!, release }
}

async function handleLink(): Promise<ILink> {
  const terminal = new Terminal({ cols: 80, rows: 4, allowProposedApi: true })
  cleanups.push(() => terminal.dispose())
  await new Promise<void>((resolve) => terminal.write(`switch to ${HANDLE}\r\n`, resolve))
  const { context } = current!
  const provider = createTerminalHandleLinkProvider({
    getTerminal: () => terminal,
    getRuntimeEnvironmentId: () => null,
    linkTooltip: document.createElement('div'),
    getLinkActionContext: () => context
  })
  const links = await new Promise<ILink[] | undefined>((resolve) =>
    provider.provideLinks(1, resolve)
  )
  return links![0]!
}

let current: ReturnType<typeof actionContext> | null = null

describe('middle-click on terminal links with Linux middle-click paste off (C21-N1)', () => {
  for (const behavior of ['open', 'actions'] as const) {
    describe(`middle click set to ${behavior}`, () => {
      beforeEach(() => {
        current = actionContext(behavior)
      })

      const expectHandled = (destination: string) => {
        if (behavior === 'open') {
          expect(current!.focused).toEqual(['terminal'])
          expect(current!.requests).toEqual([])
        } else {
          expect(current!.requests).toEqual([destination])
          expect(current!.focused).toEqual([])
        }
      }

      it('acts on a printed file path', () => {
        const { result, release } = middleClick((event) =>
          handleTerminalFileLink(FILE, null, null, event, DEPS, current!.context)
        )
        expect(release.defaultPrevented).toBe(true)
        expect(result).toBe(true)
        expect(opened).toEqual(behavior === 'open' ? [FILE] : [])
        expectHandled(FILE)
      })

      it('acts on an OSC 8 file link', () => {
        const { result } = middleClick((event) =>
          handleOscLink(`file://${FILE}`, event, { ...DEPS, linkActionContext: current!.context })
        )
        expect(result).toBe(true)
        expect(opened).toEqual(behavior === 'open' ? [FILE] : [])
        expectHandled(`file://${FILE}`)
      })

      it('acts on a terminal handle', async () => {
        const link = await handleLink()
        expect(link.text).toBe(HANDLE)
        middleClick((event) => link.activate(event, link.text))
        expectHandled(HANDLE)
      })
    })
  }
})
