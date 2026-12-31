import { join, posix, win32 } from 'node:path'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { ARKLOOP_ACP_DIALECT } from '../acp/acp-dialects/arkloop-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

/** `arkloop acp` reads `_meta.arkLoop` on `session/new` and on every reopen. */
export const deliverArkLoopInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text }) => {
    const arkLoop = { systemPrompt: { append: text } }
    return { sessionMeta: { arkLoop }, resumeSessionMeta: { arkLoop } }
  }
}

const ARKLOOP_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['arkloop'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) => {
    if (args[0] === 'resume' && args[1] && !args[1].startsWith('-')) {
      return { target: args[1] }
    }
    return resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['--resume']
    })
  }
}

export function arkLoopInstallDirectories(
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') {
    return [win32.join(homePath, '.local', 'bin')]
  }
  return [posix.join(homePath, '.local', 'bin'), '/usr/local/bin']
}

export const ARKLOOP_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'arkloop',
  command: 'arkloop',
  // No bypass flag; Orca approves permission requests individually under Full access.
  args: () => ['acp'],
  env: {},
  dialect: ARKLOOP_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('arkloop')?.loginCommand ?? [],
  account: directoryAccountBinding('LOOP_HOME', (homePath) => join(homePath, '.ark-agent-loop')),
  installDirectories: ({ homePath }) => arkLoopInstallDirectories(homePath),
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    listsOnDemand: true,
    // Prefer ACP `session/delete` when advertised; ephemeral listing sessions need no post-exit cleanup.
    discardSession: async () => undefined
  },
  modelConfigFiles: ({ env, homePath }) => {
    const loopHome = env.LOOP_HOME || join(homePath, '.ark-agent-loop')
    return [
      env.LOOP_CONFIG_FILE || join(loopHome, 'config', 'application.conf'),
      join(loopHome, 'arkloop-prefs.json')
    ]
  },
  instructions: deliverArkLoopInstructions,
  transcriptImport: null,
  sessionHistory: ARKLOOP_SESSION_HISTORY,
  // Prefer `session/resume` (no transcript replay) when advertised; falls back to `session/load` automatically.
  resumePreference: 'resume'
}
