import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from '#shared/agent-launch/startup/agent-executable-args'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequenced } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { envSelectsAgyAdcAuth } from '../chat/antigravity-chat-credential'
import { extractLeadingEnvAssignments } from '#shared/shell/launch/command-environment'
import { AGY_HOST_SELECTION } from '../accounts/agy-account-selection'
import { terminalProfile } from './agy-terminal-profile'
import { agyMaintenanceCommand, checkAgyTerminalVersion } from '../antigravity-cli-version'

type Options = { command?: string; cwd?: string; env?: NodeJS.ProcessEnv }

export async function routeTerminalAgy(options: Options, env: NodeJS.ProcessEnv, agent?: string) {
  const startup = options.env?.[sequenced]
  const command = startup || options.command
  if (!command) {
    return
  }
  const setCommand = (next: string) => {
    if (startup && options.env) {
      options.env[sequenced] = next
    } else {
      options.command = next
    }
  }
  const warn = async () => {
    if (await AGY_HOST_SELECTION.atLaunch()) {
      setCommand(
        `printf '%s\\n' 'This custom agy command runs on the computer’s own login.' >&2; ${command}`
      )
    }
  }
  const slice = unwrapAgentCommandSlice(command, 'posix')
  const { end } = slice
  const start = slice.start || /^cd[ \t]+[\w./~-]+[ \t]*;[ \t]*/.exec(command)?.[0].length || 0
  const parsed = tokenizeStartupCommand(command.slice(start, end), 'posix')
  const known = agent === 'antigravity'
  if (!parsed.ok) {
    return known || /\bagy\b/.test(command) ? warn() : undefined
  }
  const { tokens, spans } = parsed
  const prefix = tokenizeStartupCommand(command.slice(0, start), 'posix')
  if (prefix.ok) {
    for (const [i, token] of prefix.tokens.entries()) {
      if (prefix.tokens[i - 1] === '-u') {
        delete env[token]
      } else {
        Object.assign(env, extractLeadingEnvAssignments([token]).env)
      }
    }
  }
  const call = ['command', 'exec', 'env'].includes(tokens[0])
  const assignments = extractLeadingEnvAssignments(tokens.slice(Number(call)))
  const first = tokens.length - assignments.rest.length
  const isAgy = (token: string) => isAgentExecutableToken(token, ['agy', 'antigravity'])
  let found = findAgentExecutableIndex(assignments.rest, 'posix', isAgy)
  if (found < 0 && (known || tokens[first] === 'nice') && isAgy(tokens[first + 1] ?? '')) {
    found = 1
  }
  if (found < 0) {
    return known || /(?:^|[\s'"/;])agy(?:[\s'";]|$)/.test(command) ? warn() : undefined
  }
  const index = first + found
  const args = tokens.slice(index + 1)
  Object.assign(env, assignments.env)
  if (
    agyMaintenanceCommand(args) ||
    envSelectsAgyAdcAuth(env) ||
    (env.HOME && env.HOME !== homedir())
  ) {
    return
  }
  const invocation = tokens.slice(first, index + 1).map((token, offset) => {
    const span = spans[first + offset]
    const raw = command.slice(start + span.start, start + span.end)
    if (raw.startsWith('~/') || (span.shellExpands && token.startsWith('$HOME/'))) {
      return token.replace(/^(~|\$HOME)\//, () => `${homedir()}/`)
    }
    return token
  })
  if (spans.slice(first, index + 1).some((span) => span.divergesFromShell)) {
    return warn()
  }
  const profile = await terminalProfile(env)
  if (!profile) {
    return
  }
  if (
    !(await checkAgyTerminalVersion(invocation[0], invocation.slice(1), args, env, options.cwd))
  ) {
    return warn()
  }
  const folder = quoteStartupArg(profile.appData, 'posix')
  const gemini = quoteStartupArg(join(homedir(), '.gemini'), 'posix')
  const before = start + spans[first].start
  const after = start + spans[index].end
  const executable = command.slice(before, after)
  const routed = `${command.slice(0, before)}env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 ${executable} --gemini_dir ${gemini} --app_data_dir ${folder}${command.slice(after)}`
  setCommand(routed)
  return profile
}
