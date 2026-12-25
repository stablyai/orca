import { join, posix, win32 } from 'node:path'
import { z } from 'zod'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Chats and terminals share Ethan's `sessions.db` under `$ETHAN_DATA_DIR` (default `~/.ethan`);
// `ethan --resume <id>` reopens a session while Session History has no scanner row agent yet.
const ETHAN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['ethan'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['-r', '--resume']
    })
}

const EthanSystemPromptCapability = lazyZodSchema(() =>
  z.object({
    orca: z.object({ systemPrompt: z.object({ append: z.literal(true) }) })
  })
)

/** Whether Ethan's ACP server appends `_meta.orca.systemPrompt.append` to its runtime context. */
export function ethanTakesSystemPrompt(initialized: InitializeResponse): boolean {
  return EthanSystemPromptCapability.safeParse(initialized.agentCapabilities?._meta).success
}

const deliverEthanInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text }) => {
    const prompt = { orca: { systemPrompt: { append: text } } }
    return {
      sessionMeta: prompt,
      resumeSessionMeta: prompt,
      takesSessionMeta: ethanTakesSystemPrompt
    }
  }
}

export function ethanInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [
      win32.join(homePath, 'AppData', 'Roaming', 'Python', 'Scripts'),
      win32.join(homePath, '.local', 'bin')
    ]
  }
  return [
    posix.join(homePath, '.local', 'bin'),
    posix.join(homePath, '.local', 'share', 'ethan-venv', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin'
  ]
}

export const ETHAN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'ethan',
  command: 'ethan',
  args: () => ['acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('ethan')?.loginCommand ?? [],
  account: directoryAccountBinding('ETHAN_DATA_DIR', (homePath) => join(homePath, '.ethan')),
  installDirectories: ({ homePath }) => ethanInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'unavailable',
    reason:
      'ethan acp does not expose an ACP model selector; the chat uses the default model in ethan config.yaml'
  },
  botToolsOff: "Ethan's ACP server doesn't load the MCP servers Orca passes to its chats",
  instructions: deliverEthanInstructions,
  transcriptImport: null,
  sessionHistory: ETHAN_SESSION_HISTORY,
  keepsEverySession: true
}
