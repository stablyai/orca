import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { OPENCLAW_ACP_DIALECT } from '../acp/acp-dialects/openclaw-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { openClawStateDirectory } from './openclaw-state-directory'

const GATEWAY_OPTIONS = new Set([
  '--profile',
  '--container',
  '--url',
  '--token-file',
  '--password-file',
  '--token',
  '--password'
])

/** Keeps only which Gateway to use: `--session` and the like would put every chat in one conversation.
 *  An option without its value stays, so OpenClaw refuses to start instead of using another Gateway. */
export function openClawAcpUserArgs(tokens: readonly string[]): string[] {
  const kept: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (GATEWAY_OPTIONS.has(token)) {
      kept.push(...tokens.slice(index, index + 2))
      index += 1
    } else if (token === '--dev' || GATEWAY_OPTIONS.has(token.split('=', 1)[0]!)) {
      kept.push(token)
    }
  }
  return kept
}

const TERMINAL_COMMANDS = new Set(['tui', 'terminal', 'chat'])

// `openclaw acp` connects to the OpenClaw Gateway, which owns the model, tools and approval rules.
export const OPENCLAW_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'openclaw',
  command: 'openclaw',
  // session/new already sets the folder, so prompts need no folder hint.
  args: () => ['acp', '--no-prefix-cwd'],
  // A saved `openclaw tui` would open the terminal screen instead of the chat server.
  commandSettingArgs: (prefixArgs) =>
    prefixArgs.filter(
      (arg, index) => !TERMINAL_COMMANDS.has(arg) || prefixArgs[index - 1] === '--profile'
    ),
  userLaunchArgs: openClawAcpUserArgs,
  env: { OPENCLAW_HIDE_BANNER: '1', OPENCLAW_SUPPRESS_NOTES: '1' },
  dialect: OPENCLAW_ACP_DIALECT,
  loginCommand: [],
  // Holds which Gateway conversation each chat's session belongs to.
  account: directoryAccountBinding('OPENCLAW_STATE_DIR', openClawStateDirectory),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  modelDiscovery: { kind: 'unavailable', reason: "OpenClaw's Gateway chooses the model" },
  // session/load opens an unknown session as an empty one; session/resume refuses it (2026.12.21-beta.2).
  resumePreference: 'resume',
  // It refuses a session that names any MCP server.
  botToolsOff: "OpenClaw doesn't load the tools Orca passes to its chats",
  transcriptImport: null,
  // Session History lists the Gateway's own ids, which never equal these.
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}
