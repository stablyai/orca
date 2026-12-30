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
import { checkAgyTerminalVersion } from '../antigravity-cli-version'

type Options = { command?: string; cwd?: string; env?: NodeJS.ProcessEnv }

export async function routeTerminalAgy(options: Options, env: NodeJS.ProcessEnv, agent?: string) {
  const startup = options.env?.[sequenced]
  const command = startup || options.command
  if (!command) {
    return
  }
  const { start, end } = unwrapAgentCommandSlice(command, 'posix')
  const parsed = tokenizeStartupCommand(command.slice(start, end), 'posix')
  if (!parsed.ok) {
    if (agent === 'antigravity' && (await AGY_HOST_SELECTION.atLaunch())) {
      throw new Error('Cannot determine the agy startup command.')
    }
    return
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
  const found = findAgentExecutableIndex(assignments.rest, 'posix', (token) =>
    isAgentExecutableToken(token, ['agy', 'antigravity'])
  )
  if (found < 0 && agent !== 'antigravity') {
    return
  }
  const index = first + Math.max(0, found)
  Object.assign(env, assignments.env)
  if (envSelectsAgyAdcAuth(env) || (env.HOME && env.HOME !== homedir())) {
    return
  }
  const profile = await terminalProfile(env)
  if (!profile) {
    return
  }
  if (!spans[index] || spans[index].divergesFromShell) {
    throw new Error('Cannot determine the agy executable.')
  }
  await checkAgyTerminalVersion(
    tokens[first],
    tokens.slice(first + 1, index + 1),
    tokens.slice(index + 1),
    env,
    options.cwd
  )
  const folder = quoteStartupArg(profile.appData, 'posix')
  const gemini = quoteStartupArg(join(homedir(), '.gemini'), 'posix')
  const before = start + spans[first].start
  const after = start + spans[index].end
  const executable = command.slice(before, after)
  const routed = `${command.slice(0, before)}env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 ${executable} --gemini_dir ${gemini} --app_data_dir ${folder}${command.slice(after)}`
  if (startup && options.env) {
    options.env[sequenced] = routed
  } else {
    options.command = routed
  }
  return profile
}
