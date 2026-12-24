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
  type AgentBrowserConsoleOutput,
  type AgentBrowserNetworkOutput
} from '../observation/agent-browser-log-entries'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { assertBrowserPasswordAgentMayRead } from '../../../browser-passwords/browser-password-agent-page-guard'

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
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        // A route sees the sign-in request, password included.
        assertBrowserPasswordAgentMayRead(target.webContentsId, '`intercept enable`')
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
      }
    )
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
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        // A HAR records request bodies, so it would keep the sign-in request's password.
        assertBrowserPasswordAgentMayRead(target.webContentsId, '`capture start`')
        const result = await this.executor.execAgentBrowser<BrowserCaptureStartResult>(
          sessionName,
          ['network', 'har', 'start']
        )
        const session = this.executor.sessions.get(sessionName)
        if (session) {
          session.activeCapture = true
        }
        return result
      }
    )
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
    browserPageId?: string
  ): Promise<BrowserNetworkLogResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const output = await this.executor.execAgentBrowser<AgentBrowserNetworkOutput>(sessionName, [
        'network',
        'requests'
      ])
      return toBrowserNetworkLogResult(output, limit)
    })
  }
}
