import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_CN_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI CN keeps sessions under `$QODERCN_CONFIG_DIR` (default `~/.qoder-cn`); Session History
// does not scan `qoder-cn` rows yet, while `resumeAgents` still guards terminal resumes.
const QODER_CN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['qoder-cn'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

const PARENTHESIZED_MODEL_LINE = /^(.*\S)\s+\(([^()\s]+)\)$/
const HEADER_RULE = /^-+$/
const TRAILING_PUNCTUATION = /[:.,;]$/

function parseQoderCnModelLine(rawLine: string): { id: string; label: string } | null {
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

/** Parses `qoderclicn --list-models` rows (`Display Name (model-id)` or bare `model-id`). */
export function parseQoderCnModelListing(stdout: string): AgentSessionModelOption[] {
  const models = new Map<string, AgentSessionModelOption>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseQoderCnModelLine(rawLine)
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

function resolveQoderCnConfigDirForEnv(
  env: Readonly<Record<string, string>>,
  homePath: string
): string {
  const configured = env.QODERCN_CONFIG_DIR?.trim()
  return configured ? configured : join(homePath, '.qoder-cn')
}

export function qoderCnInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, '.qoder-cn', 'bin', 'qoderclicn'),
      win32.join(homePath, '.qoder-cn', 'bin'),
      win32.join(homePath, '.qoder-cn', 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.qoder-cn', 'bin'),
    posix.join(homePath, '.qoder-cn', 'entry')
  ]
}

export const QODER_CN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder-cn',
  command: 'qoderclicn',
  args: () => ['--acp'],
  env: {},
  dialect: QODER_CN_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder-cn')?.loginCommand ?? [],
  account: directoryAccountBinding('QODERCN_CONFIG_DIR', (homePath) => join(homePath, '.qoder-cn')),
  installDirectories: ({ homePath }) => qoderCnInstallDirectories(homePath),
  // Qoder enforces its own modes. Below 1.1.109, the oldest build seen offering `auto`, the chat keeps
  // Orca-answered Ask/Full access.
  permissionModeConfig: {
    minimumVersion: '1.1.109',
    values: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'yolo'
    },
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderCnModelListing,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveQoderCnConfigDirForEnv(env, homePath), 'settings.json')
  ],
  instructions: deliverAppendSystemPromptFileInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_CN_SESSION_HISTORY
}
