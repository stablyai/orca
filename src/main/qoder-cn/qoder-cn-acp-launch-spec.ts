import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptInstructions } from '../acp/launch/acp-instructions'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Qoder CLI CN keeps its sessions under `~/.qoder-cn`; `-r/--resume` reopens by id and
// `-c/--continue` reopens the most recent one.
const QODER_CN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['qoder-cn'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

function parseQoderCnModels(stdout: string): AgentSessionModelOption[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== 'MODEL')
    .map((line) => ({
      id: line,
      label: line,
      isDefault: line === 'Auto',
      efforts: []
    }))
}

export const QODER_CN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder-cn',
  command: 'qoderclicn',
  // The terminal agent's Command setting runs the TUI; chats always use the `--acp` server.
  ignoreAgentCommandSetting: true,
  args: () => ['--acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('qoder-cn')?.loginCommand ?? [],
  account: directoryAccountBinding('QODER_CN_HOME', (homePath) => join(homePath, '.qoder-cn')),
  installDirectories: ({ homePath }) => [
    join(homePath, '.qoder-cn', 'bin', 'qoderclicn'),
    join(homePath, '.qoder-cn', 'entry')
  ],
  modelDiscovery: {
    kind: 'command',
    args: ['--list-models'],
    parse: parseQoderCnModels,
    listingNamesConfiguredModel: false
  },
  modelConfigFiles: ({ homePath }) => [join(homePath, '.qoder-cn', 'settings.json')],
  // Qoder CLI CN accepts `--append-system-prompt=<file>` like OMP does.
  instructions: deliverAppendSystemPromptInstructions,
  // Its ACP server rejects non-absolute stdio MCP commands (e.g. Orca's `npx browse`),
  // so resolve them or leave the tool out.
  absoluteMcpCommands: true,
  transcriptImport: null,
  sessionHistory: QODER_CN_SESSION_HISTORY
}