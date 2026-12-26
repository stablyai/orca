import { BrowserError } from '../../browser-error'
import { parseShellArgs, UnclosedShellQuoteError } from '../../../../shared/shell-args'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { isTeamBrowserAgentCookieAccessBlocked } from '../../browser-team-policy'
import { assertAgentBrowserPassthroughStaysOnPage } from '../protocol/agent-browser-passthrough-arguments'
import {
  BATCH_OPTIONS,
  hasMetaExitFlag,
  parseBatchStepTokens
} from '../observation/agent-browser-passthrough-frame-scope'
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
function passthroughElementArgs([command, ...operands]: readonly string[]): string[] {
  if (command === 'batch') {
    const elements: string[] = []
    for (const step of operands) {
      if (BATCH_OPTIONS.has(step)) {
        continue
      }
      const stepArgs = parseBatchStepTokens(step)
      if (stepArgs[0] === 'snapshot' && !hasMetaExitFlag(stepArgs)) {
        break
      }
      elements.push(...passthroughElementArgs(stepArgs))
    }
    return elements
  }
  const explicit = operands.filter((arg) => arg.startsWith('@') || arg.startsWith('ref='))
  const firstPositional = operands.find((arg) => !arg.startsWith('-'))
  return command && ELEMENT_FIRST_COMMANDS.has(command) && firstPositional
    ? [firstPositional, ...explicit]
    : explicit
}
