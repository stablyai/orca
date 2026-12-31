import { BrowserError } from '../../browser-error'
import { parseShellArgs, UnclosedShellQuoteError } from '#shared/shell-args'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { isTeamBrowserAgentCookieAccessBlocked } from '../../browser-team-policy'
import { assertAgentBrowserPassthroughStaysOnPage } from '../protocol/agent-browser-passthrough-arguments'
import { passthroughElementArgs } from '../protocol/agent-browser-passthrough-elements'
import {
  resolveCallerPassthroughPaths,
  type AgentBrowserPassthroughCaller
} from '../protocol/agent-browser-passthrough-paths'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { claimBrowserPasswordAgentScript } from '../../../browser-passwords/browser-password-agent-page-guard'

export class AgentBrowserPassthroughCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'enqueueTargetedCommand' | 'execAgentBrowser' | 'notePassthroughFrameScope'
    >
  ) {}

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
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        claimBrowserPasswordAgentScript(target.webContentsId, 'exec')
        try {
          const result = await this.executor.execAgentBrowser(sessionName, args, { cliArgv: true })
          this.executor.notePassthroughFrameScope(sessionName, target.webContentsId, args, result)
          return result
        } catch (error) {
          this.executor.notePassthroughFrameScope(
            sessionName,
            target.webContentsId,
            args,
            undefined,
            true
          )
          throw error
        }
      },
      // Raw commands and batches can click or press keys too.
      { elements: passthroughElementArgs(args), allowFlagElements: true, blockFileChooser: true }
    )
  }
}
