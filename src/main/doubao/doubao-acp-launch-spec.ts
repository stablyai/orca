import { join } from 'node:path'
import { z } from 'zod'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { isStdioMcpServer } from '../acp/launch/acp-mcp-server'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  const listing = z.object({
    type: z.literal('result'),
    subtype: z.literal('success'),
    is_error: z.literal(false),
    result: z.object({
      type: z.literal('model_list'),
      models: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          is_default: z.boolean(),
          efforts: z.array(z.string().min(1)),
          default_effort: z.string().nullish()
        })
      )
    })
  })
  const parsed = listing.safeParse(parseJsonOrUndefined(stdout))
  if (!parsed.success) {
    return []
  }
  return parsed.data.result.models.map((model) => ({
    id: model.id,
    label: model.name,
    isDefault: model.is_default,
    defaultEffort: model.default_effort ?? undefined,
    efforts: model.efforts.map((value) => ({ value, label: value }))
  }))
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: {
    // The native selector has an ID, but no category in the ACP response.
    permissionConfig: { category: 'permissions', defaultId: '_permissions' }
  },
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: directoryAccountBinding(
    process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
    (homePath) => homePath
  ),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? env.APPDATA
        ? [join(env.APPDATA, 'npm')]
        : []
      : [join(homePath, '.npm-global', 'bin')],
  permissionModeConfig: {
    values: { ask: 'ask_always', auto: 'ask_risky', 'full-access': 'always_allow' }
  },
  async openSessionWithMcp(servers, initialized, open) {
    const capabilities = initialized.agentCapabilities?.mcpCapabilities
    const supported = servers.filter(
      (server) => isStdioMcpServer(server) || capabilities?.[server.type] === true
    )
    try {
      return await open(supported)
    } catch (error) {
      if (
        supported.length === 0 ||
        !(error instanceof AcpAgentError) ||
        error.code !== -32603 ||
        typeof error.data !== 'object' ||
        error.data === null ||
        !('reason' in error.data) ||
        error.data.reason !== 'mcp_server_start_failed'
      ) {
        throw error
      }
      return open([])
    }
  },
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: true
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  keepsEverySession: true
}
