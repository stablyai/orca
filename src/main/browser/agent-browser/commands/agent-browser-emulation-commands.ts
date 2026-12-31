import type {
  BrowserViewportResetResult,
  BrowserViewportResult,
  BrowserGeolocationResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { BrowserWindow } from 'electron'
import { applyAgentViewport, parseAgentDevice } from './agent-browser-viewport'
import { touchEmulationParams as touchParams } from '../../cdp/input/guest-touch-emulation'
import { agentBrowserSetMediaArguments } from '../protocol/agent-browser-set-media-arguments'
import {
  browserSignInOrigin,
  setBrowserGuestHttpAuthCredentials
} from '../../guest-lifecycle/prompts/browser-http-auth-credentials'
import { resolveUnqueuedTarget } from './agent-browser-unqueued-target'
import { agentBrowserOfflineCommand } from '../protocol/agent-browser-offline'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'

export class AgentBrowserEmulationCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'assertCommandAdmission'
      | 'browserManager'
      | 'connectDeviceSession'
      | 'createPageUnavailableError'
      | 'enqueueTargetedCommand'
      | 'execAgentBrowser'
      | 'getWebContents'
      | 'requireTargetWebContents'
      | 'resolveCommandTarget'
      | 'sessions'
    >
  ) {}

  async setViewport(
    width: number,
    height: number,
    scale = 1,
    mobile = false,
    worktreeId?: string,
    browserPageId?: string,
    hold = false
  ): Promise<BrowserViewportResult> {
    const run = async (_sessionName: string, target: ResolvedBrowserCommandTarget) => {
      const wc = this.executor.requireTargetWebContents(target)
      const override = { width, height, deviceScaleFactor: scale, mobile }
      // The preset path: metrics, touch and the matching user agent, queued with the pane's own writes.
      await applyAgentViewport(this.executor.browserManager, wc, target, override, { hold })
      // Metrics-only resize can leave the compositor at its old size and crop remote screencasts.
      await sendGuestCdpCommand(wc, 'Emulation.setVisibleSize', { width, height }).catch(() => {})
      return override
    }
    // Transient sizes and popups outside the pane rely on the helper's debugger lease.
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, run, {
      ensureSession: hold ? 'popup' : true
    })
  }

  /** Drops the agent's viewport; the page goes back to the user's preset, or to the pane's size. */
  async resetViewport(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserViewportResetResult> {
    const run = async (_sessionName: string, target: ResolvedBrowserCommandTarget) => {
      const wc = this.executor.requireTargetWebContents(target)
      await applyAgentViewport(this.executor.browserManager, wc, target, null, { hold: true })
      // No pane box resizes an offscreen page back, so undo setViewport's visible size here.
      const [width, height] = wc.isOffscreen()
        ? (BrowserWindow.fromWebContents(wc)?.getContentSize() ?? [])
        : []
      if (width && height) {
        await sendGuestCdpCommand(wc, 'Emulation.setVisibleSize', { width, height }).catch(() => {})
      }
    }
    await this.executor.enqueueTargetedCommand(worktreeId, browserPageId, run, {
      ensureSession: 'popup'
    })
    return { reset: true }
  }

  async setGeolocation(
    lat: number,
    lon: number,
    _accuracy?: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserGeolocationResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser<BrowserGeolocationResult>(sessionName, [
        'set',
        'geo',
        String(lat),
        String(lon)
      ])
    })
  }

  async setDevice(name: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const run = () => this.executor.execAgentBrowser(sessionName, ['set', 'device', name])
        const session = this.executor.sessions.get(sessionName)
        if (!session) {
          throw this.executor.createPageUnavailableError(sessionName)
        }
        await this.executor.connectDeviceSession(sessionName, session)
        const { result, metrics, identity } = await session.proxy.withDevicePreset(run)
        const wc = this.executor.requireTargetWebContents(target)
        const size = metrics ?? result
        const mobile =
          !!size && typeof size === 'object' && 'mobile' in size && size.mobile === true
        if (!metrics) {
          await sendGuestCdpCommand(wc, 'Emulation.setTouchEmulationEnabled', touchParams(mobile))
        }
        const device = parseAgentDevice(size, !!metrics)
        if (device) {
          // Held across loads like `viewport`, but the page keeps the device's own user agent.
          const override = { ...device, mobile }
          const options = { hold: true, device: { live: !metrics, identity } }
          await applyAgentViewport(this.executor.browserManager, wc, target, override, options)
        }
        return result
      }
    )
  }

  async setOffline(state?: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.executor.execAgentBrowser(
        sessionName,
        agentBrowserOfflineCommand(state, this.executor.sessions.get(sessionName)?.offline)
      )
    )
  }

  async setHeaders(
    headersJson: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.executor.execAgentBrowser(sessionName, ['set', 'headers', headersJson])
    )
  }

  async setCredentials(
    user: string,
    pass: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const { webContentsId } = resolveUnqueuedTarget(this.executor, worktreeId, browserPageId)
    const wc = this.executor.getWebContents(webContentsId)
    const signInOrigin = wc && browserSignInOrigin(wc, this.executor.browserManager)
    // Not queued while the site asks: the page's queued commands wait on this answer.
    if (signInOrigin) {
      return setBrowserGuestHttpAuthCredentials(wc, user, pass, signInOrigin)
    }
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_session, target) =>
        setBrowserGuestHttpAuthCredentials(
          this.executor.requireTargetWebContents(target),
          user,
          pass
        )
    )
  }

  async setMedia(
    colorScheme?: string,
    reducedMotion?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const args = agentBrowserSetMediaArguments(colorScheme, reducedMotion)
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.executor.execAgentBrowser(sessionName, args)
    )
  }
}
