import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { deliverDoubaoInstructions } from '../acp/launch/acp-instructions'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

type DoubaoModelListing = {
  models?: {
    id?: string
    name?: string
    is_default?: boolean
    efforts?: string[]
    default_effort?: string
  }[]
}

// `doubao model list --json` logs progress lines first and ends with one result envelope:
// {"type":"result","subtype":"success","result":{"type":"model_list","models":[...]}}
export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  const lines = stdout.split('\n').map((line) => line.trim())
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.startsWith('{') || !line.includes('"model_list"')) {
      continue
    }
    let listing: DoubaoModelListing
    try {
      listing = (JSON.parse(line) as { result?: DoubaoModelListing }).result ?? {}
    } catch {
      continue
    }
    const models = listing.models ?? []
    return models.flatMap((model) => {
      if (!model.id || !model.name) {
        return []
      }
      return [
        {
          id: model.id,
          label: model.name,
          isDefault: model.is_default === true,
          defaultEffort: model.default_effort,
          efforts: (model.efforts ?? []).map((effort) => ({ value: effort, label: effort }))
        }
      ]
    })
  }
  return []
}

// Doubao keeps one login per OS user under `~/Library/Application Support/doubao_cli` and honours no
// home variable, so chats share that login: the binding names a home Orca records but never moves,
// and leaves the child's environment alone.
const DOUBAO_ACCOUNT: AcpAccountBinding = {
  pin: { accountHomeVariable: 'HOME' },
  resolve: async ({ stateDirectory }) => ({ variable: 'HOME', path: stateDirectory }),
  environment: (_home, env) => env
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: ['doubao', 'login'],
  account: DOUBAO_ACCOUNT,
  installDirectories: ({ homePath }) => [
    join(homePath, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ],
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: false
  },
  // Its ACP declares no system-prompt channel; Doubao reads the folder's AGENTS.md instead.
  instructions: deliverDoubaoInstructions,
  // The same writer owns that file, so Orca never adds one just for visuals.
  instructionsInWorkspace: true,
  // Its ACP server keeps sessions in Doubao's own store; Orca's Session History does not read it.
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  }
}
