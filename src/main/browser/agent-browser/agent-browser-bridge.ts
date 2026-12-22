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
import { parseShellArgs, UnclosedShellQuoteError } from '../../../shared/shell-args'
import { getActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { isTeamBrowserAgentCookieAccessBlocked } from '../browser-team-policy'
import { assertAgentBrowserPassthroughStaysOnPage } from './protocol/agent-browser-passthrough-arguments'
import {
  resolveCallerPassthroughPaths,
  type AgentBrowserPassthroughCaller
} from './protocol/agent-browser-passthrough-paths'
import {
  forgetUnroutedPatterns,
  interceptPatterns,
  toInterceptList
} from './protocol/agent-browser-intercept'
import { agentBrowserCookieSetArguments } from './protocol/agent-browser-cookie-set-arguments'
import { AgentBrowserBridgeInteractionCommands } from './commands/agent-browser-bridge-interaction-commands'
import { sendGuestCdpCommand } from '../cdp/debugger/guest-cdp-command'
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult,
  type AgentBrowserConsoleOutput,
  type AgentBrowserNetworkOutput
} from './observation/agent-browser-log-entries'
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
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const session = this.requireLiveSession(sessionName)
      const routes = await interceptPatterns(patterns)
      this.requireLiveSession(sessionName, session)
      await this.syncRoutes(sessionName, routes)
      return { enabled: true, patterns: routes }
    })
  }

  async interceptDisable(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserInterceptDisableResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      await this.execAgentBrowser(sessionName, ['network', 'unroute'])
      this.pageInterceptPatterns.delete(sessionName)
      this.sessions.get(sessionName)?.activeInterceptPatterns.clear()
      return { disabled: true }
    })
  }

  async interceptList(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ requests: unknown[] }> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) =>
      toInterceptList(await this.execAgentBrowser(sessionName, ['network', 'requests']))
    )
  }

  // TODO: Per-request continue/block requires agent-browser support.

  async captureStart(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStartResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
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

  async exec(
    command: string,
    worktreeId?: string,
    browserPageId?: string,
    caller?: AgentBrowserPassthroughCaller
  ): Promise<unknown> {
    let parsed: string[]
    try {
      parsed = parseShellArgs(command.trim())
    } catch (error) {
      if (error instanceof UnclosedShellQuoteError) {
        throw new BrowserError(
          'invalid_argument',
          'Browser command has an unclosed quote. \\" is a literal quote; put a value that ends in a backslash in single quotes, or end it with \\\\.'
        )
      }
      throw error
    }
    assertAgentBrowserPassthroughStaysOnPage(parsed, {
      blockCookies:
        isTeamBrowserAgentCookieAccessBlocked() && isAgentRpcCaller(getActiveRpcCaller())
    })
    const args = resolveCallerPassthroughPaths(parsed, caller)
    return this.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        try {
          const session = this.requireLiveSession(sessionName)
          const result = await this.execAgentBrowser(sessionName, args, { cliArgv: true })
          this.notePassthroughFrameScope(sessionName, target.webContentsId, args, result)
          const routes = this.pageInterceptPatterns.get(sessionName)
          if (routes) {
            const active = this.requireLiveSession(sessionName, session).activeInterceptPatterns
            const assertCurrent = () => this.requireLiveSession(sessionName, session)
            await forgetUnroutedPatterns(args, result, routes, active, assertCurrent)
            if (!routes.size && this.pageInterceptPatterns.get(sessionName) === routes) {
              this.pageInterceptPatterns.delete(sessionName)
            }
          }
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
