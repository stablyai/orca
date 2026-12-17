import { join, posix, win32 } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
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

/** Parses `--list-models` rows (`Display Name (model-id)` or bare `model-id`). */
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

type QoderAgent = 'qoder' | 'qoder-cn'

export function qoderInstallDirectories(
  agent: QoderAgent,
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  const folder = `.${agent}`
  if (platform === 'win32') {
    return [
      win32.join(homePath, folder, 'bin', agent === 'qoder' ? 'qodercli' : 'qoderclicn'),
      win32.join(homePath, folder, 'bin'),
      win32.join(homePath, folder, 'entry')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, folder, 'bin'),
    posix.join(homePath, folder, 'entry')
  ]
}

function qoderLaunchSpec(agent: QoderAgent): AcpLaunchSpec {
  const international = agent === 'qoder'
  const prefix = international ? 'QODER' : 'QODERCN'
  const variable = `${prefix}_CONFIG_DIR`
  const defaultHome = (homePath: string, env: NodeJS.ProcessEnv) => {
    const root = resolveAbsoluteDirOverride(env[`${prefix}_CLI_HOME`], homePath)
    const name = env[`${prefix}_CONFIG_DIR_NAME`]?.normalize('NFC')
    // Only a single folder name can override the default; the CLI validates its spelling.
    const folder =
      name && name !== '.' && name !== '..' && !/[/\\:]/.test(name) ? name : `.${agent}`
    return join(root, folder)
  }
  const sessionHistory: StructuredAgentSessionHistory = {
    // Only the international edition has a Session History scanner.
    rowAgents: international ? ['qoder'] : [],
    resumeAgents: [agent],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      })
  }
  return {
    agent,
    command: international ? 'qodercli' : 'qoderclicn',
    args: () => ['--acp'],
    env: {},
    dialect: QODER_CN_ACP_DIALECT,
    loginCommand: agentSessionSetupFor(agent)?.loginCommand ?? [],
    account: directoryAccountBinding(variable, defaultHome),
    installDirectories: ({ homePath }) => qoderInstallDirectories(agent, homePath),
    modelDiscovery: {
      kind: 'command',
      args: ['--list-models'],
      parse: parseQoderModelListing,
      listingNamesConfiguredModel: false
    },
    modelConfigFiles: ({ env, homePath }) => [
      join(resolveAbsoluteDirOverride(env[variable], defaultHome(homePath, env)), 'settings.json')
    ],
    instructions: deliverAppendSystemPromptFileInstructions,
    // Qoder rejects non-absolute stdio MCP commands.
    absoluteMcpCommands: true,
    transcriptImport: null,
    sessionHistory
  }
}

export const QODER_LAUNCH_SPEC = qoderLaunchSpec('qoder')
export const QODER_CN_LAUNCH_SPEC = qoderLaunchSpec('qoder-cn')
