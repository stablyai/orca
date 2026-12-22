import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import type { StructuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { ZCODE_STRUCTURED_AGENT } from './launch/zcode-structured-agent-definition'
import { ZCODE_TRANSCRIPT_IMPORT } from './zcode-transcript-import'
import { resolveStructuredAgentCommandAsync } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'

export const ZCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['zcode'],
  rowSessionId: (link) => link.handle.nativeId,
  // `zcode --resume <id>`; zcode chats resume through their provider handles, and a terminal
  // resume of a chat-owned conversation is refused as a second writer.
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, { targetless: [], markers: ['--resume'] })
}

export const ZCODE_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: ZCODE_STRUCTURED_AGENT,
  transcriptImport: ZCODE_TRANSCRIPT_IMPORT,
  sessionHistory: ZCODE_SESSION_HISTORY,
  modelCatalog: () => ({
    kind: 'unavailable',
    reason: 'ZCode reports its models after the app-server opens the conversation.'
  }),
  supportsLocation: supportsSupervisedProviderChildLocation,
  chatProgram: {
    resolve: async (env, commandSettings) => {
      const homePath = env.HOME ?? env.USERPROFILE
      const pathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null
      const options = { pathEnv, ...(homePath ? { homePath } : {}) }
      const resolved = await resolveStructuredAgentCommandAsync('zcode', commandSettings, options)
      return {
        command: resolved.command,
        prefixArgs: resolved.prefixArgs,
        env: { ...env }
      }
    }
  },
  resolveAccountHome: async ({ launchEnv }) =>
    agentSessionAccountHome(
      ZCODE_STRUCTURED_AGENT,
      launchEnv.ZCODE_HOME?.trim() || join(homedir(), '.zcode')
    )
}
