import { join, posix, win32 } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { readAtomcodeConfiguredModel } from './atomcode-configured-model'

export const ATOMCODE_AGENT_ID = 'atomcode' as const

/** AtomCode CLI candidate locations, searched after PATH on the execution host. */
export function atomcodeInstallDirectories(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  const path = platform === 'win32' ? win32 : posix
  const prefix = env['ATOMCODE_PREFIX']?.trim()
  const directories =
    platform === 'win32'
      ? [win32.join(env['LOCALAPPDATA']?.trim() || win32.join(homePath, 'AppData', 'Local'), 'AtomCode')]
      : [posix.join(homePath, '.local', 'bin'), '/usr/local/bin']
  // Both official installers accept an absolute prefix. Do not add a relative path or a search list.
  if (prefix && path.isAbsolute(prefix) && !prefix.includes(path.delimiter)) {
    directories.unshift(prefix)
  }
  return [...new Set(directories)]
}

// Native ACP history import and terminal resume flags are not advertised.
const ATOMCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

export const ATOMCODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: ATOMCODE_AGENT_ID,
  command: 'atomcode',
  // Native ACP server; model selection is applied inside the session via session/set_config_option.
  args: () => ['acp', '--no-telemetry'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor(ATOMCODE_AGENT_ID)?.loginCommand ?? [],
  account: directoryAccountBinding('ATOMCODE_HOME', (homePath) => join(homePath, '.atomcode')),
  installDirectories: ({ env, homePath }) => atomcodeInstallDirectories(env, homePath),
  configuredModel: (env) => Promise.resolve(readAtomcodeConfiguredModel(env)),
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  transcriptImport: null,
  sessionHistory: ATOMCODE_SESSION_HISTORY
}
