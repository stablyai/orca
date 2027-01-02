import type {
  BrowserClickResult,
  BrowserFillResult,
  BrowserSelectResult,
  BrowserScrollResult,
  BrowserHoverResult,
  BrowserDragResult,
  BrowserCheckResult,
  BrowserFocusResult,
  BrowserClearResult,
  BrowserSelectAllResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { assertClipboardTextWriteWithinLimitWithYield } from '#shared/clipboard/clipboard-text'
import { BrowserError } from '../../browser-error'
import {
  CHECKED_STATE_FUNCTION,
  FILL_ELEMENT_FUNCTION,
  SELECT_OPTION_TARGET_FUNCTION,
  FOCUS_ELEMENT_FUNCTION,
  SCROLL_VIEW_FUNCTION,
  SELECT_ALL_ELEMENT_FUNCTION
} from '../../cdp/input/browser-element-functions'
import { parseCdpKeyEvent } from '../../cdp/input/cdp-keyboard-us-layout'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { AgentBrowserElementCalls } from './agent-browser-element-calls'
import { dragElement } from './agent-browser-element-drag'
import type { AgentBrowserKeyCommands } from './agent-browser-key-commands'

// What agent-browser scrolls when no amount is given.
const DEFAULT_SCROLL_PIXELS = 300

export class AgentBrowserElementCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'enqueueInertAction' | 'enqueuePageAction' | 'enqueueTargetedCommand' | 'execAgentBrowser'
    >,
    private readonly elementCalls: AgentBrowserElementCalls,
    private readonly keys: Pick<AgentBrowserKeyCommands, 'pressKeysInPage'>
  ) {}

  async click(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserClickResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser<BrowserClickResult>(sessionName, [
          'click',
          element
        ])
      },
      { elements: [element] }
    )
  }

  async dblclick(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserClickResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser<BrowserClickResult>(sessionName, [
          'dblclick',
          element
        ])
      },
      { elements: [element] }
    )
  }

  async hover(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserHoverResult> {
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser<BrowserHoverResult>(sessionName, [
          'hover',
          element
        ])
      },
      { elements: [element] }
    )
  }

  async drag(
    from: string,
    to: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserDragResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await dragElement(this.executor, this.elementCalls, sessionName, from, to)
        return { dragged: { from, to } }
      },
      { elements: [from, to] }
    )
  }

  async focus(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserFocusResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await this.elementCalls.actOnElement(
          sessionName,
          element,
          'focus',
          FOCUS_ELEMENT_FUNCTION,
          {
            movesFocus: true
          }
        )
        return { focused: element }
      },
      { elements: [element] }
    )
  }

  async fill(
    element: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserFillResult> {
    await assertClipboardTextWriteWithinLimitWithYield(value)
    // agent-browser's fill types into whatever holds focus and sends text per character; set the
    // resolved element's value in one call instead.
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await this.elementCalls.actOnElement(sessionName, element, 'fill', FILL_ELEMENT_FUNCTION, {
          args: [value],
          movesFocus: true
        })
        return { filled: element }
      },
      { requireScopedTarget: true, elements: [element] }
    )
  }

  async clear(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserClearResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        await this.elementCalls.actOnElement(sessionName, element, 'clear', FILL_ELEMENT_FUNCTION, {
          args: [''],
          movesFocus: true
        })
        return { cleared: element }
      },
      { requireScopedTarget: true, elements: [element] }
    )
  }

  async select(
    element: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserSelectResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        // The helper reports success for any element; only a <select> has options to choose.
        await this.elementCalls.actOnElement(
          sessionName,
          element,
          'select an option in',
          SELECT_OPTION_TARGET_FUNCTION,
          { args: [value] }
        )
        await this.executor.execAgentBrowser(sessionName, ['select', element, value])
        return { selected: value }
      },
      { elements: [element] }
    )
  }

  async selectAll(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserSelectAllResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const focused = await this.elementCalls.actOnElement(
          sessionName,
          element,
          'select all in',
          SELECT_ALL_ELEMENT_FUNCTION,
          { movesFocus: true }
        )
        // Code editors select their whole document from the shortcut, beyond the DOM they render;
        // an element that can't take focus keeps the DOM selection instead.
        const shortcut = parseCdpKeyEvent(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
        if (focused === true && shortcut) {
          await this.keys.pressKeysInPage(sessionName, target, [shortcut])
        }
        return { selected: element }
      },
      { elements: [element] }
    )
  }

  async check(
    element: string,
    checked: boolean,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCheckResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        const command = checked ? 'check' : 'uncheck'
        const target = await this.elementCalls.captureElement(sessionName, element)
        await this.executor.execAgentBrowser(sessionName, [command, element])
        // The helper clicks and reports success, whether or not the page let the change stand.
        await this.elementCalls
          .callElementFunction(sessionName, target, element, command, CHECKED_STATE_FUNCTION, {
            args: [checked],
            awaitPromise: true
          })
          .catch((error: unknown) => {
            // A change that opens another page leaves nothing to look at.
            if (
              error instanceof BrowserError &&
              error.code === 'browser_element_not_interactable'
            ) {
              throw error
            }
          })
        return { checked }
      },
      { elements: [element] }
    )
  }

  async scroll(
    direction: BrowserScrollResult['scrolled'],
    amount?: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserScrollResult> {
    return this.executor.enqueueInertAction(worktreeId, browserPageId, async (sessionName) => {
      // agent-browser scrolls the window, which app layouts keep still while a panel inside scrolls.
      const target = await this.elementCalls.captureElement(sessionName, ':root', {
        pointAtTarget: false
      })
      const distance = (direction === 'up' ? -1 : 1) * (amount ?? DEFAULT_SCROLL_PIXELS)
      const scrolled = await this.elementCalls.callElementFunction(
        sessionName,
        target,
        'the page',
        'scroll',
        SCROLL_VIEW_FUNCTION,
        { args: [distance] }
      )
      if (scrolled === true) {
        return { scrolled: direction }
      }
      const args = ['scroll', direction]
      if (amount != null) {
        args.push(String(amount))
      }
      await this.executor.execAgentBrowser(sessionName, args)
      return { scrolled: direction }
    })
  }

  async scrollIntoView(
    element: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser(sessionName, ['scrollintoview', element])
      },
      { elements: [element] }
    )
  }

  async highlight(selector: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser(sessionName, ['highlight', selector])
      },
      { elements: [selector] }
    )
  }

  async find(
    locator: string,
    value: string,
    action: string,
    text?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const args =
      text !== undefined ? ['find', locator, value, action, text] : ['find', locator, value, action]
    const run = (sessionName: string): Promise<unknown> =>
      this.executor.execAgentBrowser(sessionName, args)
    // `text` reads the element; every other find action acts on it.
    return action === 'text'
      ? this.executor.enqueueTargetedCommand(worktreeId, browserPageId, run)
      : this.executor.enqueuePageAction(worktreeId, browserPageId, run)
  }
}
