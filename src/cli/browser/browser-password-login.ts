import type {
  BrowserPasswordAgentLoginEntry,
  BrowserPasswordAgentLoginResult,
  BrowserPasswordAgentLoginsResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlagAllowingEmpty, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'

// A person confirms each login (Touch ID or a dialog), so the call waits for them.
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

function assertDesktopRuntime({ client }: HandlerContext): void {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'browser_password_unsupported',
      'Saved logins work only in Orca desktop browser tabs on this computer, not through a paired or remote Orca.'
    )
  }
}

async function pageTarget(context: HandlerContext): Promise<{ page: string; worktree?: string }> {
  // Why required: a login must never land on whatever tab the user happens to be looking at.
  getRequiredStringFlag(context.flags, 'page')
  const target = await getBrowserCommandTarget(context.flags, context.cwd, context.client)
  if (!target.page) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --page')
  }
  return target.worktree ? { page: target.page, worktree: target.worktree } : { page: target.page }
}

function formatEntry(entry: BrowserPasswordAgentLoginEntry): string {
  const lastUse =
    entry.lastUsedAt === null
      ? 'never used'
      : `last used ${new Date(entry.lastUsedAt).toISOString()}`
  return `${entry.id}  ${entry.username || '(no username)'}  ${entry.origin}  ${lastUse}`
}

/** --entry or --username: absent, or a real value. */
function loginChoiceFlag(context: HandlerContext, name: 'entry' | 'username'): string | undefined {
  const value = getOptionalStringFlagAllowingEmpty(context.flags, name)
  // Why: dropping an empty one would let Orca pick a login the agent never named.
  if (value !== undefined && value.trim() === '') {
    throw new RuntimeClientError('invalid_argument', `--${name} needs a value.`)
  }
  return value
}

function formatLogins(result: BrowserPasswordAgentLoginsResult): string {
  if (result.entries.length === 0) {
    return `No saved logins for ${result.origin || 'this page'}.`
  }
  return [`Saved logins for ${result.origin}:`, ...result.entries.map(formatEntry)].join('\n')
}

function formatLogin(result: BrowserPasswordAgentLoginResult): string {
  const lines = [`status: ${result.status}`]
  if (result.entryId) {
    lines.push(`entry: ${result.entryId}`)
  }
  if (result.detail) {
    lines.push(result.detail)
  }
  for (const candidate of result.candidates ?? []) {
    lines.push(`  ${formatEntry(candidate)}`)
  }
  return lines.join('\n')
}

export const BROWSER_PASSWORD_LOGIN_HANDLERS: Record<string, CommandHandler> = {
  'browser logins': async (context) => {
    assertDesktopRuntime(context)
    const target = await pageTarget(context)
    const result = await context.client.call<BrowserPasswordAgentLoginsResult>(
      'browser.passwordLogins',
      target
    )
    printResult(result, context.json, formatLogins)
  },
  'browser login': async (context) => {
    assertDesktopRuntime(context)
    const entry = loginChoiceFlag(context, 'entry')
    const username = loginChoiceFlag(context, 'username')
    if (entry !== undefined && username !== undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass --entry or --username, not both.')
    }
    const target = await pageTarget(context)
    // A bot run's token lets Orca know which bot asks, for a login that allows that bot.
    const botToken = readInjectedBotToken()
    const result = await context.client.call<BrowserPasswordAgentLoginResult>(
      'browser.passwordLogin',
      {
        ...target,
        ...(entry !== undefined ? { entry } : {}),
        ...(username !== undefined ? { username } : {}),
        submit: context.flags.get('submit') === true,
        ...(botToken ? { botToken } : {})
      },
      { timeoutMs: LOGIN_TIMEOUT_MS }
    )
    printResult(result, context.json, formatLogin)
  }
}
