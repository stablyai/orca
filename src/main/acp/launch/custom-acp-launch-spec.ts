import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import {
  expandHomeArgs,
  expandHomeEnv,
  expandLeadingHome
} from '#shared/shell/command-resolution/node-cli-command-resolution'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from '../acp-dialects/acp-steering-dialect'
import { directoryAccountBinding } from './acp-account-binding'
import { writeFolderContextFile } from './acp-folder-context-file'
import type { AcpInstructionsDelivery } from './acp-instructions'
import type { AcpLaunchSpec } from './acp-launch-contract'

// Custom ACP agents have no shared protocol channel for standing instructions; writing them into
// AGENTS.md lets standard ACP harnesses read them at start and compaction while keeping user text.
const deliverCustomAcpInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text, cwd }) => {
    const written = await writeFolderContextFile(cwd, 'AGENTS.md', 'custom ACP', text)
    return written ? {} : null
  }
}

/** What starts a custom ACP agent is typed as in a shell, but none reads it: `~/` is this host's home. */
export function customAcpLaunchAtHome(
  typed: Pick<CustomAcpAgentConfig, 'command' | 'env'> & { args: readonly string[] }
): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: expandLeadingHome(typed.command, process.platform),
    args: expandHomeArgs(typed.args),
    env: expandHomeEnv(typed.env ?? {})
  }
}

/** Compiles a user-defined custom ACP connector config into a standard generic AcpLaunchSpec. */
export function buildCustomAcpLaunchSpec(config: CustomAcpAgentConfig): AcpLaunchSpec {
  const { command, args, env } = customAcpLaunchAtHome(config)
  const fullAccessArgs = expandHomeArgs(config.fullAccessArgs ?? [])
  const permissionModes = config.permissionModes
  const icon = customAcpAgentIcon(config)
  return {
    agent: config.id,
    displayName: config.name,
    ...(icon ? { iconUrl: icon.url } : {}),
    ...(icon?.monochrome ? { iconMonochrome: true as const } : {}),
    custom: true,
    command,
    ignoreAgentCommandSetting: true,
    args: ({ fullAccess }) => [...args, ...(fullAccess && !permissionModes ? fullAccessArgs : [])],
    env,
    dialect: {
      ...GENERIC_ACP_DIALECT,
      sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, live: true }
    },
    loginCommand: expandHomeArgs(config.loginCommand ?? []),
    account: directoryAccountBinding(
      process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
      (homePath) => homePath
    ),
    installDirectories: () => [],
    ...(permissionModes ? { permissionModeConfig: { values: permissionModes } } : {}),
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      listsOnDemand: true
    },
    keepsEverySession: true,
    absoluteMcpCommands: 'when-refused',
    instructions: deliverCustomAcpInstructions,
    instructionsInWorkspace: true,
    transcriptImport: null,
    sessionHistory: {
      rowAgents: [],
      rowSessionId: (link) => link.handle.nativeId,
      parseResumeArgs: () => null
    }
  }
}
