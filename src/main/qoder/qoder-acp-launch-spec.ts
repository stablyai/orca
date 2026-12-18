import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { qoderUserConfigDir } from './qoder-config-dir'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import {
  resumeInvocationFromOptions,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const PARENTHESIZED_MODEL_LINE = /^(.*\S)\s+\(([^()\s]+)\)$/
const HEADER_RULE = /^-+$/
const TRAILING_PUNCTUATION = /[:.,;]$/

function parseQoderModelLine(rawLine: string): { id: string; label: string } | null {
  const line = stripAnsiEscapeSequences(rawLine).trim()
  if (!line || line === 'MODEL' || HEADER_RULE.test(line)) {
    return null
  }
  const match = PARENTHESIZED_MODEL_LINE.exec(line)
  if (match) {
    const label = match[1].trim()
    const id = match[2]
    return id.startsWith('-') || id.endsWith('…') ? null : { id, label }
  }
  if (
    /\s/.test(line) ||
    line.startsWith('-') ||
    line.endsWith('…') ||
    TRAILING_PUNCTUATION.test(line)
  ) {
    return null
  }
  return { id: line, label: line }
}

/** Parses `qodercli --list-models` / `qoderclicn --list-models` rows (`Display Name (model-id)` or bare `model-id`). */
export function parseQoderModelListing(stdout: string): AgentSessionModelOption[] {
  const models = new Map<string, AgentSessionModelOption>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseQoderModelLine(rawLine)
    if (!parsed || models.has(parsed.id)) {
      continue
    }
    models.set(parsed.id, {
      id: parsed.id,
      label: parsed.label,
      isDefault: parsed.id.toLowerCase() === 'auto',
      efforts: [],
      // `--list-models` omits reasoning effort options; live chats establish them.
      effortsKnown: false
    })
  }
  return [...models.values()]
}

export function parseQoderResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  return resumeInvocationFromOptions(args, {
    targetless: ['-c', '--continue'],
    markers: ['-r', '--resume']
  })
}

export function qoderEditionInstallDirectories(
  homePath: string,
  configDirName: '.qoder' | '.qoder-cn',
  binaryName: 'qodercli' | 'qoderclicn',
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, configDirName, 'bin', binaryName),
      win32.join(homePath, configDirName, 'bin'),
      win32.join(homePath, configDirName, 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, configDirName, 'bin'),
    posix.join(homePath, configDirName, 'entry')
  ]
}

export function qoderInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  return qoderEditionInstallDirectories(homePath, '.qoder', 'qodercli', platform)
}

// Qoder CLI keeps sessions under `$QODER_CONFIG_DIR` (or `$QODER_CLI_HOME/.qoder`, default `~/.qoder`),
// which Session History scans as `qoder` rows; `rowAgents` also guards `qodercli` / `qoder` terminal resumes.
const QODER_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['qoder'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseQoderResumeArgs
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder',
  command: 'qodercli',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder')?.loginCommand ?? [],
  account: directoryAccountBinding('QODER_CONFIG_DIR', (homePath, env) =>
    join(resolveAbsoluteDirOverride(env.QODER_CLI_HOME, homePath), '.qoder')
  ),
  installDirectories: ({ homePath }) => qoderInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(qoderUserConfigDir(env, homePath, '.qoder'), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}
