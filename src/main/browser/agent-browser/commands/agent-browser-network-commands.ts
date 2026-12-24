import type {
  BrowserInterceptEnableResult,
  BrowserInterceptDisableResult,
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserConsoleResult,
  BrowserNetworkLogResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult,
  type AgentBrowserConsoleOutput
} from '../observation/agent-browser-log-entries'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'

export class AgentBrowserNetworkCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'enqueueTargetedCommand' | 'execAgentBrowser' | 'pendingInterceptRestore' | 'sessions'
    >
  ) {}

  async interceptEnable(
    patterns?: string[],
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserInterceptEnableResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const urlPattern = patterns?.[0] ?? '**/*'
      const args = ['network', 'route', urlPattern]
      const result = await this.executor.execAgentBrowser<BrowserInterceptEnableResult>(
        sessionName,
        args
      )
      const session = this.executor.sessions.get(sessionName)
      if (session) {
        this.executor.pendingInterceptRestore.delete(sessionName)
        session.activeInterceptPatterns = patterns?.length ? patterns : ['*']
      }
      return result
    })
  }

  async interceptDisable(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserInterceptDisableResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = await this.executor.execAgentBrowser<BrowserInterceptDisableResult>(
        sessionName,
        ['network', 'unroute']
      )
      const session = this.executor.sessions.get(sessionName)
      if (session) {
        this.executor.pendingInterceptRestore.delete(sessionName)
        session.activeInterceptPatterns = []
      }
      return result
    })
  }

  async interceptList(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ requests: unknown[] }> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser<{
        requests: unknown[]
      }>(sessionName, ['network', 'requests'])
    })
  }

  // TODO: Per-request continue/block requires agent-browser support.

  async captureStart(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStartResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = await this.executor.execAgentBrowser<BrowserCaptureStartResult>(sessionName, [
        'network',
        'har',
        'start'
      ])
      const session = this.executor.sessions.get(sessionName)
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
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = await this.executor.execAgentBrowser<BrowserCaptureStopResult>(sessionName, [
        'network',
        'har',
        'stop'
      ])
      const session = this.executor.sessions.get(sessionName)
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
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const output = await this.executor.execAgentBrowser<AgentBrowserConsoleOutput>(sessionName, [
        'console'
      ])
      return toBrowserConsoleResult(output, limit)
    })
  }

  async networkLog(
    limit?: number,
    worktreeId?: string,
    browserPageId?: string,
    requestHeaders = false
  ): Promise<BrowserNetworkLogResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      // unknown: the mapper checks the shape itself before reading header values.
      const output = await this.executor.execAgentBrowser<unknown>(sessionName, [
        'network',
        'requests'
      ])
      const capture = this.executor.sessions.get(sessionName)?.proxy.debuggerChannel.requestHeaders
      return toBrowserNetworkLogResult(output, limit, requestHeaders && { capture })
    })
  }
}
