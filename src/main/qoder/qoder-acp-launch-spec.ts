import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI keeps sessions under `$QODER_CONFIG_DIR` (default `~/.qoder`); Session History
// does not scan `qoder` rows yet, while `resumeAgents` still guards terminal resumes.
const QODER_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qoder'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

function resolveQoderConfigDirForEnv(
  env: Readonly<Record<string, string>>,
  homePath: string
): string {
  const configured = env.QODER_CONFIG_DIR?.trim()
  return configured ? configured : join(homePath, '.qoder')
}

export function qoderInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, '.qoder', 'bin', 'qodercli'),
      win32.join(homePath, '.qoder', 'bin'),
      win32.join(homePath, '.qoder', 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.qoder', 'bin'),
    posix.join(homePath, '.qoder', 'entry')
  ]
}

/** Explicit allowlist of `qodercli --acp`-safe user flags: Orca owns the session's model, effort and
 *  permission mode, so only the launch-time context window is forwarded (`1000000` tokens = 1M). */
function qoderUserLaunchArgs(tokens: readonly string[]): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (!token) {
      continue
    }
    const separator = token.indexOf('=')
    if ((separator === -1 ? token : token.slice(0, separator)) !== '--context-window') {
      continue
    }
    const next = tokens[index + 1]
    let value = ''
    if (separator === -1) {
      if (next && !next.startsWith('-')) {
        value = next
        index += 1
      }
    } else {
      value = token.slice(separator + 1)
    }
    if (/^[1-9]\d*$/.test(value)) {
      forwarded.push('--context-window', value)
    }
  }
  return forwarded
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder',
  command: 'qodercli',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder')?.loginCommand ?? [],
  account: directoryAccountBinding('QODER_CONFIG_DIR', (homePath) => join(homePath, '.qoder')),
  installDirectories: ({ homePath }) => qoderInstallDirectories(homePath),
  // `--list-models` prints display names only, while the chat's model select uses keys (dfmodel …).
  // A disposable session lists the select's own ids, labels and effort options, so catalog rows match chats.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveQoderConfigDirForEnv(env, homePath), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  userLaunchArgs: qoderUserLaunchArgs,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}
