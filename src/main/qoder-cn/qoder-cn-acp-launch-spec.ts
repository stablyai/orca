import { join, posix, win32 } from 'node:path'
import { parse as parseJsonc, stripComments, visit } from 'jsonc-parser'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import type { AcpModelConfigInput } from '../acp/discovery/acp-model-discovery-policy'
import { assertJsonTextStructureWithinLimits } from '#shared/json-stream/json-text-structure-limit'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_CN_ACP_DIALECT } from '../acp/acp-dialects/qoder-cn-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { qoderUserConfigDir } from '../qoder/qoder-config-dir'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

type QoderEdition = {
  agent: 'qoder' | 'qoder-cn'
  command: string
  configVariable: string
  configDirName: '.qoder' | '.qoder-cn'
  historyAgents: Pick<StructuredAgentSessionHistory, 'rowAgents' | 'resumeAgents'>
  minimumVersions?: AcpLaunchSpec['minimumVersions']
}

const PARENTHESIZED_MODEL_LINE = /^(.*\S)\s+\(([^()\s]+)\)$/
const MAX_CHAT_MODEL_ID_LENGTH = 256 // AgentSessionExecutionOptionsSchema
const HEADER_RULE = /^-+$/
const TRAILING_PUNCTUATION = /[:.,;]$/

function qoderSettingsFile(
  { env, homePath }: AcpModelConfigInput,
  configDirName: QoderEdition['configDirName']
): string {
  return join(qoderUserConfigDir(env, homePath, configDirName), 'settings.json')
}

function configuredModelIds(settings: Buffer | undefined): Map<string, string[]> {
  const byLabel = new Map<string, string[]>()
  if (!settings) {
    return byLabel
  }
  let config: unknown
  try {
    const text = withoutByteOrderMark(settings.toString('utf8'))
    const limits = { structuralTokens: 64 * 1024, nestingDepth: 32 }
    try {
      assertJsonTextStructureWithinLimits(text, limits)
      config = JSON.parse(text)
    } catch {
      assertJsonTextStructureWithinLimits(stripComments(text), limits)
      // Stop at the first syntax error instead of allocating one error per invalid byte.
      const options = { allowTrailingComma: true }
      visit(
        text,
        {
          onError: () => {
            throw new SyntaxError('Invalid Qoder settings')
          }
        },
        options
      )
      config = parseJsonc(text, [], options)
    }
  } catch {
    return byLabel
  }
  if (!isPlainRecord(config) || !isPlainRecord(config.providers)) {
    return byLabel
  }
  for (const [key, provider] of Object.entries(config.providers)) {
    if (
      !key ||
      key.startsWith('-') ||
      !isPlainRecord(provider) ||
      !Array.isArray(provider.models)
    ) {
      continue
    }
    // Oversized keys still block ambiguous prefixes. Keep only enough to prove they cannot be sent.
    const providerId = key.slice(0, MAX_CHAT_MODEL_ID_LENGTH)
    for (const entry of provider.models) {
      if (!isPlainRecord(entry) || typeof entry.model !== 'string' || !entry.model) {
        continue
      }
      const name = entry.displayName === undefined ? entry.model : entry.displayName
      if (typeof name !== 'string') {
        continue
      }
      const label = stripAnsiEscapeSequences(name).trim() || entry.model
      const models = byLabel.get(label) ?? []
      models.push(`${providerId}/${entry.model}`)
      byLabel.set(label, models)
    }
  }
  for (const [label, ids] of byLabel) {
    if (ids.length > 1) {
      byLabel.set(label, [...new Set(ids)].sort())
    }
  }
  return byLabel
}

// IDs with the same visible prefix are adjacent. A shared label alone cannot identify a provider.
function uniqueModelId(ids: string[] | undefined, prefix: string): string | undefined {
  if (!ids || !prefix) {
    return undefined
  }
  let start = 0
  let end = ids.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (ids[mid] <= prefix) {
      start = mid + 1
    } else {
      end = mid
    }
  }
  const id = ids[start]
  if (
    !id?.startsWith(prefix) ||
    ids[start + 1]?.startsWith(prefix) ||
    id.length > MAX_CHAT_MODEL_ID_LENGTH ||
    /[()\s\p{Cc}]/u.test(id) ||
    id.endsWith('…')
  ) {
    return undefined
  }
  return id
}

function parseQoderCnModelLine(rawLine: string): { id: string; label: string } | null {
  const line = stripAnsiEscapeSequences(rawLine).trim()
  if (!line || line === 'MODEL' || HEADER_RULE.test(line)) {
    return null
  }
  const match = PARENTHESIZED_MODEL_LINE.exec(line)
  if (match) {
    const label = match[1].trim()
    const id = match[2]
    return id.startsWith('-') || (id.endsWith('…') && label.endsWith('…')) ? null : { id, label }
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
export function parseQoderCnModelListing(
  stdout: string,
  settings?: Buffer
): AgentSessionModelOption[] {
  let configured: Map<string, string[]> | undefined
  const models = new Map<string, AgentSessionModelOption>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseQoderCnModelLine(rawLine)
    if (!parsed) {
      continue
    }
    const { id: listed, label } = parsed
    const id = listed.endsWith('…')
      ? uniqueModelId((configured ??= configuredModelIds(settings)).get(label), listed.slice(0, -1))
      : listed
    if (!id || models.has(id)) {
      continue
    }
    models.set(id, {
      id,
      label,
      isDefault: id.toLowerCase() === 'auto',
      efforts: [],
      // `--list-models` omits reasoning effort options; live chats establish them.
      effortsKnown: false
    })
  }
  return [...models.values()]
}

export function qoderInstallDirectories(
  homePath: string,
  { command, configDirName }: Pick<QoderEdition, 'command' | 'configDirName'>,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, configDirName, 'bin', command),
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

function qoderLaunchSpec(edition: QoderEdition): AcpLaunchSpec {
  const { agent, command, configVariable, configDirName, historyAgents, minimumVersions } = edition
  return {
    agent,
    command,
    args: () => ['--acp'],
    env: {},
    dialect: QODER_CN_ACP_DIALECT,
    loginCommand: agentSessionSetupFor(agent)?.loginCommand ?? [],
    account: directoryAccountBinding(configVariable, (homePath, env) =>
      qoderUserConfigDir(env, homePath, configDirName)
    ),
    minimumVersions,
    installDirectories: ({ homePath }) => qoderInstallDirectories(homePath, edition),
    modelDiscovery: {
      kind: 'command',
      args: ['--list-models'],
      usesConfigFiles: true,
      parse: (stdout, input) =>
        parseQoderCnModelListing(
          stdout,
          input?.configFiles?.get(qoderSettingsFile(input, configDirName))
        ),
      listingNamesConfiguredModel: false
    },
    modelConfigFiles: (input) => [qoderSettingsFile(input, configDirName)],
    instructions: deliverAppendSystemPromptFileInstructions,
    // Its ACP server rejects non-absolute stdio MCP commands (e.g. `npx`), so resolve or omit them.
    absoluteMcpCommands: true,
    transcriptImport: null,
    sessionHistory: {
      ...historyAgents,
      rowSessionId: (link) => link.handle.nativeId,
      parseResumeArgs: (args) =>
        resumeInvocationFromOptions(args, {
          targetless: ['-c', '--continue'],
          markers: ['-r', '--resume']
        })
    }
  }
}

export const QODER_LAUNCH_SPEC = qoderLaunchSpec({
  agent: 'qoder',
  command: 'qodercli',
  configVariable: 'QODER_CONFIG_DIR',
  configDirName: '.qoder',
  historyAgents: { rowAgents: ['qoder'] },
  // Oldest release checked that has `--list-models`.
  minimumVersions: ['1.0.15']
})

export const QODER_CN_LAUNCH_SPEC = qoderLaunchSpec({
  agent: 'qoder-cn',
  command: 'qoderclicn',
  configVariable: 'QODERCN_CONFIG_DIR',
  configDirName: '.qoder-cn',
  // Session History does not scan `qoder-cn` rows yet; `resumeAgents` still guards terminal resumes.
  historyAgents: { rowAgents: [], resumeAgents: ['qoder-cn'] }
})
