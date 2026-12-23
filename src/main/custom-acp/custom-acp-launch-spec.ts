import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { writeFolderContextFile } from '../acp/launch/acp-folder-context-file'
import type { StructuredAgentCommand } from '../native-chat/agent-launch/structured-agent-command-resolution'

export function customAcpInvocation(invocation: StructuredAgentCommand): StructuredAgentCommand {
  const program = invocation.configuredProgram?.toLowerCase()
  // StarFactory starts its terminal UI unless ACP is the first argument.
  if (
    program &&
    /^star(?:\.(?:exe|cmd|bat|com))?$/.test(program) &&
    invocation.prefixArgs.length === 0
  ) {
    return { ...invocation, prefixArgs: ['acp'] }
  }
  return invocation
}

export const CUSTOM_ACP_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'custom-acp',
  command: 'custom-acp',
  args: () => [],
  env: {},
  dialect: {},
  loginCommand: [],
  account: directoryAccountBinding('CUSTOM_ACP_HOME', (homePath) => join(homePath, '.custom-acp')),
  installDirectories: () => [],
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  instructions: {
    eachStart: true,
    launch: async ({ cwd, text }) => {
      return (await writeFolderContextFile(cwd, 'AGENTS.local.md', 'Custom ACP', text)) ? {} : null
    }
  },
  instructionsInWorkspace: true,
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  }
}
