import type {
  BrowserCookieGetResult,
  BrowserCookieSetResult,
  BrowserCookieDeleteResult,
  BrowserCookie,
  BrowserViewportResetResult,
  BrowserViewportResult,
  BrowserGeolocationResult,
  BrowserInterceptEnableResult,
  BrowserInterceptDisableResult,
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserConsoleResult,
  BrowserNetworkLogResult
} from '../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../browser-error'
import { parseShellArgs } from '../../../shared/shell-args'
import { assertAgentBrowserPassthroughStaysOnPage } from './protocol/agent-browser-passthrough-arguments'
import {
  resolveCallerPassthroughPaths,
  type AgentBrowserPassthroughCaller
} from './protocol/agent-browser-passthrough-paths'
import { agentBrowserCookieSetArguments } from './protocol/agent-browser-cookie-set-arguments'
import { AgentBrowserBridgeInteractionCommands } from './commands/agent-browser-bridge-interaction-commands'
import { sendGuestCdpCommand } from '../cdp/debugger/guest-cdp-command'
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult,
  type AgentBrowserConsoleOutput,
  type AgentBrowserNetworkOutput
} from './observation/agent-browser-log-entries'
import {
  assertBrowserPasswordAgentMayRead,
  claimBrowserPasswordAgentScript
} from '../../browser-passwords/browser-password-agent-page-guard'
import { BrowserWindow } from 'electron'
import { applyAgentViewport } from './commands/agent-browser-viewport'

export class AgentBrowserBridge extends AgentBrowserBridgeInteractionCommands {
  async cookieGet(
    _url?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieGetResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return (await this.execAgentBrowser(sessionName, [
        'cookies',
        'get'
      ])) as BrowserCookieGetResult
    })
  }

  async cookieSet(
    cookie: Partial<BrowserCookie>,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieSetResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const args = agentBrowserCookieSetArguments(cookie)
      return (await this.execAgentBrowser(sessionName, args)) as BrowserCookieSetResult
    })
  }

  async cookieDelete(
    name: string,
    domain?: string,
    url?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieDeleteResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (_sessionName, target) => {
      const wc = this.requireTargetWebContents(target)
      // agent-browser's `cookies clear` ignores filters and wipes the profile's whole cookie jar.
      const { deleteCookieByName } = await import('../cookies/browser-cookie-delete-by-name')
      return deleteCookieByName((method, params) => sendGuestCdpCommand(wc, method, params), name, {
        domain,
        url,
        pageUrl: wc.getURL()
      })
    })
  }

  async setViewport(
    width: number,
    height: number,
    scale = 1,
    mobile = false,
    worktreeId?: string,
    browserPageId?: string,
    hold = false
  ): Promise<BrowserViewportResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (_sessionName, target) => {
      const wc = this.getWebContents(target.webContentsId)
      if (!wc) {
        throw new BrowserError('browser_tab_not_found', 'Tab is no longer available')
      }
      const override = { width, height, deviceScaleFactor: scale, mobile }
      // The preset path: metrics, touch and the matching user agent, queued with the pane's own writes.
      await applyAgentViewport(this.browserManager, wc, target, override, { hold })
      // Metrics-only resize can leave the compositor at its old size and crop remote screencasts.
      await sendGuestCdpCommand(wc, 'Emulation.setVisibleSize', { width, height }).catch(() => {})
      return override
    })
  }

  /** Drops the agent's viewport; the page goes back to the user's preset, or to the pane's size. */
  async resetViewport(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserViewportResetResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (_sessionName, target) => {
      const wc = this.getWebContents(target.webContentsId)
      if (!wc) {
        throw new BrowserError('browser_tab_not_found', 'Tab is no longer available')
      }
      await applyAgentViewport(this.browserManager, wc, target, null, { hold: true })
      // No pane box resizes an offscreen page back, so undo setViewport's visible size here.
      const [width, height] = wc.isOffscreen()
        ? (BrowserWindow.fromWebContents(wc)?.getContentSize() ?? [])
        : []
      if (width && height) {
        await sendGuestCdpCommand(wc, 'Emulation.setVisibleSize', { width, height }).catch(() => {})
      }
      return { reset: true }
    })
  }

  async setGeolocation(
    lat: number,
    lon: number,
    _accuracy?: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserGeolocationResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return (await this.execAgentBrowser(sessionName, [
        'set',
        'geo',
        String(lat),
        String(lon)
      ])) as BrowserGeolocationResult
    })
  }

  async interceptEnable(
    patterns?: string[],
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserInterceptEnableResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      // A route sees the sign-in request, password included.
      assertBrowserPasswordAgentMayRead(target.webContentsId, '`intercept enable`')
      const urlPattern = patterns?.[0] ?? '**/*'
      const args = ['network', 'route', urlPattern]
      const result = (await this.execAgentBrowser(
        sessionName,
        args
      )) as BrowserInterceptEnableResult
      const session = this.sessions.get(sessionName)
      if (session) {
        this.pendingInterceptRestore.delete(sessionName)
        session.activeInterceptPatterns = patterns?.length ? patterns : ['*']
      }
      return result
    })
  }

  async interceptDisable(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserInterceptDisableResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = (await this.execAgentBrowser(sessionName, [
        'network',
        'unroute'
      ])) as BrowserInterceptDisableResult
      const session = this.sessions.get(sessionName)
      if (session) {
        this.pendingInterceptRestore.delete(sessionName)
        session.activeInterceptPatterns = []
      }
      return result
    })
  }

  async interceptList(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ requests: unknown[] }> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return (await this.execAgentBrowser(sessionName, ['network', 'requests'])) as {
        requests: unknown[]
      }
    })
  }

  // TODO: Per-request continue/block requires agent-browser support.

  async captureStart(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStartResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      // A HAR records request bodies, so it would keep the sign-in request's password.
      assertBrowserPasswordAgentMayRead(target.webContentsId, '`capture start`')
      const result = (await this.execAgentBrowser(sessionName, [
        'network',
        'har',
        'start'
      ])) as BrowserCaptureStartResult
      const session = this.sessions.get(sessionName)
      if (session) {
        session.activeCapture = true
      }
      return result
    })
  }

  async captureStop(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStopResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = (await this.execAgentBrowser(sessionName, [
        'network',
        'har',
        'stop'
      ])) as BrowserCaptureStopResult
      const session = this.sessions.get(sessionName)
      if (session) {
        session.activeCapture = false
      }
      return result
    })
  }

  async consoleLog(
    limit?: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserConsoleResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser's `console --json` data has this shape.
      const output = (await this.execAgentBrowser(sessionName, [
        'console'
      ])) as AgentBrowserConsoleOutput
      return toBrowserConsoleResult(output, limit)
    })
  }

  async networkLog(
    limit?: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserNetworkLogResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser's `network requests --json` data has this shape.
      const output = (await this.execAgentBrowser(sessionName, [
        'network',
        'requests'
      ])) as AgentBrowserNetworkOutput
      return toBrowserNetworkLogResult(output, limit)
    })
  }

  /**
   * Runs work in the page's command turn, between the agent's commands, without starting an
   * agent-browser session. A saved-login fill runs here, so a capture, route, screenshot or download
   * queued before it has ended, and published its state, before the fill checks for one.
   */
  async runInPageTurn<T>(
    worktreeId: string | undefined,
    browserPageId: string,
    work: () => Promise<T>
  ): Promise<T> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, work, { ensureSession: false })
  }

  async exec(
    command: string,
    worktreeId?: string,
    browserPageId?: string,
    caller?: AgentBrowserPassthroughCaller
  ): Promise<unknown> {
    const parsed = parseShellArgs(command.trim())
    assertAgentBrowserPassthroughStaysOnPage(parsed)
    const args = resolveCallerPassthroughPaths(parsed, caller)
    return this.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        claimBrowserPasswordAgentScript(target.webContentsId, 'exec')
        try {
          const result = await this.execAgentBrowser(sessionName, args, { cliArgv: true })
          this.notePassthroughFrameScope(sessionName, target.webContentsId, args, result)
          return result
        } catch (error) {
          this.notePassthroughFrameScope(sessionName, target.webContentsId, args, undefined, true)
          throw error
        }
      },
      // Raw commands and batches can click or press keys too.
      { elements: passthroughElementArgs(args), allowFlagElements: true, blockFileChooser: true }
    )
  }
}

// Commands whose first operand is an element, where agent-browser reads a bare `e2` as a ref.
const ELEMENT_FIRST_COMMANDS = new Set([
  'click',
  'dblclick',
  'hover',
  'focus',
  'check',
  'uncheck',
  'fill',
  'type',
  'select',
  'scrollintoview',
  'upload',
  'highlight',
  'download',
  'drag'
])

// Free text such as `keyboard type e2` is not a ref; explicit `@e2`/`ref=e2` are refs anywhere.
function passthroughElementArgs([command, ...operands]: string[]): string[] {
  const explicit = operands.filter((arg) => arg.startsWith('@') || arg.startsWith('ref='))
  const firstPositional = operands.find((arg) => !arg.startsWith('-'))
  return command && ELEMENT_FIRST_COMMANDS.has(command) && firstPositional
    ? [firstPositional, ...explicit]
    : explicit
}
