import type { ChildProcess } from 'node:child_process'
import type { WebContents } from 'electron'
import type { CdpWsProxy } from '../../cdp/transport/cdp-ws-proxy'
import type { AgentBrowserOfflineState } from '../protocol/agent-browser-offline'
import { AgentBrowserSessionInterceptRoutes } from './agent-browser-session-intercept-routes'

/** One page's helper session: what the running helper was told and has not yet lost. */
export class AgentBrowserSession {
  readonly routes = new AgentBrowserSessionInterceptRoutes()
  private timeouts = 0
  private capturing = false
  private process: ChildProcess | null = null
  // agent-browser keeps the `snapshot --delta` baseline in this session's daemon.
  private deltaBaseline = false
  private offlineState: AgentBrowserOfflineState | undefined
  // True while `exec frame` has scoped agent-browser to a child iframe; clears on cross-document did-navigate or `frame main`.
  private childFrameScope = false
  private stopWatchingFrameNavigation: (() => void) | undefined

  constructor(
    readonly proxy: CdpWsProxy,
    readonly cdpEndpoint: string,
    // Revalidate after queue delay, when the tab may have disappeared.
    readonly webContentsId: number,
    readonly browserPageId = ''
  ) {}

  get consecutiveTimeouts(): number {
    return this.timeouts
  }

  get activeCapture(): boolean {
    return this.capturing
  }

  get activeProcess(): ChildProcess | null {
    return this.process
  }

  get hasDeltaBaseline(): boolean {
    return this.deltaBaseline
  }

  get offline(): AgentBrowserOfflineState | undefined {
    return this.offlineState
  }

  get scopedToChildFrame(): boolean {
    return this.childFrameScope
  }

  noteTimeout(): number {
    return ++this.timeouts
  }

  noteReply(): void {
    this.timeouts = 0
  }

  /** A best-effort check must not count toward retiring the helper. */
  restoreTimeoutCount(count: number): void {
    this.timeouts = count
  }

  noteCapture(running: boolean): void {
    this.capturing = running
  }

  noteProcessStarted(child: ChildProcess): void {
    this.process = child
  }

  noteProcessEnded(child: ChildProcess | null): void {
    if (this.process === child) {
      this.process = null
    }
  }

  noteDeltaBaseline(): void {
    this.deltaBaseline = true
  }

  forgetDeltaBaseline(): void {
    this.deltaBaseline = false
  }

  noteOffline(state: AgentBrowserOfflineState | undefined): void {
    this.offlineState = state
  }

  forgetHelperState(): void {
    this.routes.forgetConnection()
    this.deltaBaseline = false
  }

  scopeToMainFrame(): void {
    this.endFrameScopeWatch()
    this.childFrameScope = false
  }

  scopeToChildFrame(wc: WebContents | null): void {
    this.endFrameScopeWatch()
    this.childFrameScope = true
    if (wc && !wc.isDestroyed()) {
      // did-navigate fires only on cross-document main-frame loads, not history.pushState or hash changes.
      const onNavigate = (): void => {
        this.childFrameScope = false
        this.stopWatchingFrameNavigation = undefined
      }
      wc.once('did-navigate', onNavigate)
      this.stopWatchingFrameNavigation = () => {
        if (!wc.isDestroyed()) {
          wc.removeListener('did-navigate', onNavigate)
        }
      }
    }
  }

  endFrameScopeWatch(): void {
    this.stopWatchingFrameNavigation?.()
    this.stopWatchingFrameNavigation = undefined
  }
}
