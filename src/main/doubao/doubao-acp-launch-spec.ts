import { join, posix, win32 } from 'node:path'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const DOUBAO_ACP_DIALECT: AcpDialect = {}

const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['doubao'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

type DoubaoRawModel = {
  id?: unknown
  name?: unknown
  is_default?: unknown
  efforts?: unknown
  default_effort?: unknown
}

/** Parses `doubao model list --json` output, ignoring `[cli-chat]` log lines and taking the last result object. */
export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  let rawModels: DoubaoRawModel[] | null = null
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') {
      continue
    }
    const obj = parsed as { type?: unknown; result?: { type?: unknown; models?: unknown } }
    if (
      obj.type === 'result' &&
      obj.result?.type === 'model_list' &&
      Array.isArray(obj.result.models)
    ) {
      rawModels = obj.result.models as DoubaoRawModel[]
    }
  }
  if (!rawModels) {
    return []
  }
  const seen = new Set<string>()
  const models: AgentSessionModelOption[] = []
  for (const item of rawModels) {
    if (typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    const efforts = Array.isArray(item.efforts)
      ? item.efforts
          .filter((effort): effort is string => typeof effort === 'string' && effort.length > 0)
          .map((effort) => ({ value: effort, label: effort }))
      : []
    const defaultEffort =
      typeof item.default_effort === 'string' && item.default_effort.trim()
        ? item.default_effort.trim()
        : undefined
    models.push({
      id: item.id,
      label: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id,
      isDefault: item.is_default === true,
      efforts,
      ...(defaultEffort ? { defaultEffort } : {})
    })
  }
  return models
}

export function doubaoInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [win32.join(homePath, '.local', 'bin'), win32.join(homePath, '.doubao', 'bin')]
  }
  return [posix.join(homePath, '.local', 'bin'), '/usr/local/bin']
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: ({ fullAccess }) => ['acp', 'serve', ...(fullAccess ? ['-y'] : [])],
  env: {},
  dialect: DOUBAO_ACP_DIALECT,
  clientInfo: { name: 'orca', version: '1' },
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: directoryAccountBinding('DOUBAO_HOME', (homePath) => join(homePath, '.doubao')),
  installDirectories: ({ homePath }) => doubaoInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: false
  },
  permissionModeConfig: {
    values: {
      ask: 'default',
      auto: 'auto',
      'full-access': 'bypass_permissions'
    },
    fullAccessAtLaunch: true
  },
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY
}
