import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { writeFolderContextFile } from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { AcpLaunchGate } from '../acp/launch/acp-launch-gate'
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
function isModelListing(value: unknown): value is DoubaoModelListing {
  return typeof value === 'object' && value !== null
}

export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  const lines = stdout.split('\n').map((line) => line.trim())
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.startsWith('{') || !line.includes('"model_list"')) {
      continue
    }
    let listing: DoubaoModelListing
    try {
      const parsed: unknown = JSON.parse(line)
      const result =
        typeof parsed === 'object' && parsed !== null && 'result' in parsed ? parsed.result : null
      listing = isModelListing(result) ? result : {}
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

// Every chat starts a process on the same OS-user login, so cold starts share a spawn window: the
// next one waits for the previous to open its session or exit, as the other shared-home agents do.
export const DOUBAO_LAUNCH_GATE = new AcpLaunchGate('Doubao Work')

// Doubao takes no system prompt over ACP, ignores `_meta`, and reads the chat folder's AGENTS.md
// again on every turn (live on 2.39.2: a codeword present at `session/new` but removed after it was
// gone on the first prompt, one written after the open was answered, and a value changed between two
// turns was picked up by the next). A folder several chats share would therefore hand one chat
// another's text whatever orders the writes, so Orca writes only where every chat in the folder
// carries the same text: a bot's own home, whose preamble is that bot's for all of its chats, and a
// tool-free run's empty folder, which nothing else reads. A home shared by a group of bots has no
// bot.json and a worktree has none either, so both are left alone.
async function isBotOwnHome(cwd: string): Promise<boolean> {
  const record = await readFile(join(cwd, 'bot.json'), 'utf8').catch(() => null)
  if (record === null) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(record)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'id' in parsed &&
      typeof parsed.id === 'string' &&
      'agent' in parsed &&
      parsed.agent === 'doubao'
    )
  } catch {
    return false
  }
}

export const deliverDoubaoInstructions: AcpInstructionsDelivery = {
  // Nothing is kept with the session: the file is what every later turn reads, so each start
  // rewrites it with the current text.
  eachStart: true,
  launch: async ({ text, cwd, ownRunFolder }) => {
    // Anywhere else the file would carry one chat's text into another's turns, and the file is the
    // only channel there is, so a chat with standing instructions does not start there.
    if (!ownRunFolder && !(await isBotOwnHome(cwd))) {
      return null
    }
    await writeFolderContextFile(cwd, 'AGENTS.md', 'Doubao', text)
    return {}
  }
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: ['doubao', 'login'],
  account: DOUBAO_ACCOUNT,
  launchGate: DOUBAO_LAUNCH_GATE,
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
  // Its ACP declares no system-prompt channel; Doubao reads the folder's AGENTS.md itself, on every
  // turn, so the delivery writes that file only in a bot's own home.
  instructions: deliverDoubaoInstructions,
  // The text reaches it through the folder's file, so Orca does not add the visuals section.
  instructionsInWorkspace: true,
  // Its ACP server keeps sessions in Doubao's own store; Orca's Session History does not read it.
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  }
}
