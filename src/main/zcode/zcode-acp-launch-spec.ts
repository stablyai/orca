import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { ZCODE_ACP_DIALECT } from '../acp/acp-dialects/zcode-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const ZCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['zcode'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['--resume']
    })
}

// Terminal-only flags stripped from a user's Command override before `app-server --stdio`.
const ZCODE_TERMINAL_VALUE_FLAGS = new Set([
  '--mode',
  '--resume',
  '-p',
  '--prompt',
  '--target',
  '--surface',
  '--workflow-mode'
])
const ZCODE_TERMINAL_BOOL_FLAGS = new Set(['-c', '--continue', '--target-replace'])
// Tool exclusions cannot be enforced by `app-server --stdio`; fail closed instead of dropping them.
const ZCODE_UNSUPPORTED_POLICY_FLAGS = new Set(['--disallowed-tools', '--disallowedTools'])

export function zcodeAppServerPrefixArgs(prefixArgs: readonly string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < prefixArgs.length; i++) {
    const token = prefixArgs[i]
    if (ZCODE_TERMINAL_BOOL_FLAGS.has(token)) {
      continue
    }
    const eq = token.indexOf('=')
    const flag = eq !== -1 ? token.slice(0, eq) : token
    if (ZCODE_UNSUPPORTED_POLICY_FLAGS.has(flag)) {
      throw withProviderDiagnostic(
        new AgentSessionPreSpawnError(
          `ZCode Chat does not support ${flag} in the Command setting`,
          { reason: 'agentCommandNotRunnable' }
        ),
        providerDiagnostic(
          `ZCode Chat cannot enforce ${flag} from the Command setting; use Terminal mode or remove ${flag}`,
          'person'
        )
      )
    }
    if (ZCODE_TERMINAL_VALUE_FLAGS.has(flag)) {
      if (eq === -1 && i + 1 < prefixArgs.length) {
        i++
      }
      continue
    }
    kept.push(token)
  }
  return kept
}

function zcodeModelConfigFiles(input: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  const base = readEnvironmentVariable(input.env, 'ZCODE_DATA_BASE_DIR')?.trim() || input.homePath
  const files = [
    join(base, '.zcode', 'v2', 'provider_config.json'),
    join(base, '.zcode', 'v2', 'credentials.json'),
    join(base, '.zcode', 'v2', 'setting.json'),
    join(base, '.zcode', 'cli', 'config.json'),
    join(base, '.zcode', 'cli', 'setting.json')
  ]
  for (const key of ['ZCODE_PERSONAL_PROVIDER_CONFIG_FILE', 'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE']) {
    const override = readEnvironmentVariable(input.env, key)?.trim()
    if (override) {
      files.push(override)
    }
  }
  return files
}

export const ZCODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'zcode',
  command: 'zcode',
  // Preserve wrapper/script prefix args (e.g. `node zcode.cjs`) while dropping terminal flags.
  commandSettingArgs: zcodeAppServerPrefixArgs,
  args: () => ['app-server', '--stdio'],
  env: {},
  dialect: ZCODE_ACP_DIALECT,
  permissionModeConfig: {
    values: {
      ask: 'build',
      'accept-edits': 'edit',
      'full-access': 'yolo'
    },
    reopenReportsEnforcedMode: true
  },
  loginCommand: agentSessionSetupFor('zcode')?.loginCommand ?? [],
  account: directoryAccountBinding('ZCODE_DATA_BASE_DIR', (homePath) => homePath),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // Deferred ZCode sessions persist only on the first prompt. Listing never sends one.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    discardSession: async () => undefined
  },
  modelConfigFiles: zcodeModelConfigFiles,
  // `zcode app-server` does not accept Orca session-open MCP servers.
  botToolsOff: "ZCode doesn't load the tools Orca passes to its chats",
  transcriptImport: null,
  sessionHistory: ZCODE_SESSION_HISTORY
}
