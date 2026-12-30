import { isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { MINIMAX_CODE_ACP_DIALECT } from './minimax-code-acp-dialect'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Pin the profile's directory so sign-in and resume stay there after an Arguments edit.
function miniMaxHome(
  homePath: string,
  env: NodeJS.ProcessEnv,
  launchArgs?: () => readonly string[]
): string {
  const read = (name: string) => readEnvironmentVariable(env, name)
  const directory = read('MINIMAX_DATA_DIR')?.trim() || read('MAVIS_DATA_DIR')?.trim()
  if (directory) {
    if (!isAbsolute(directory)) {
      throw new Error('MiniMax Code requires an absolute data directory for Chat')
    }
    return directory
  }
  const { values } = parseArgs({
    args: [...(launchArgs?.() ?? [])],
    options: { profile: { type: 'string' } },
    strict: false
  })
  const profile = values.profile ?? (read('MINIMAX_PROFILE') || 'default')
  if (
    typeof profile !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(profile) ||
    profile.includes('..') ||
    profile.endsWith('.') ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(profile)
  ) {
    throw new Error('Invalid MiniMax Code profile name')
  }
  const home = read(process.platform === 'win32' ? 'USERPROFILE' : 'HOME')
  return join(
    home && isAbsolute(home) ? home : homePath,
    profile === 'default' ? '.minimax' : `.minimax-${profile}`
  )
}

const account = directoryAccountBinding('MINIMAX_DATA_DIR', miniMaxHome)

export const MINIMAX_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'minimax-code',
  command: 'mcode',
  args: () => ['acp'],
  // The chat's pinned directory picks the profile, so the Command setting cannot.
  commandSettingArgs: (args) =>
    args.filter(
      (arg, index) =>
        !/^--(profile|config)(=|$)/.test(arg) && !/^--(profile|config)$/.test(args[index - 1] ?? '')
    ),
  userLaunchArgs: (tokens) => {
    const end = tokens.indexOf('--')
    const flags = end === -1 ? tokens : tokens.slice(0, end)
    return flags.filter((flag) => flag === '--ptc' || flag === '--no-ptc')
  },
  env: {},
  dialect: MINIMAX_CODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('minimax-code')?.loginCommand ?? [],
  account: {
    ...account,
    // mcode also reads these two; an empty profile is no profile.
    environment: (home, env) => {
      const pinned = account.environment(home, {})
      const overrides = { ...pinned, MAVIS_DATA_DIR: pinned.MINIMAX_DATA_DIR, MINIMAX_PROFILE: '' }
      return overlayEnvironmentVariables(env, overrides, process.platform)
    }
  },
  installDirectories: ({ homePath }) => [
    join(homePath, '.minimax-code', 'bin'),
    join(homePath, '.minimax-code')
  ],
  // 0.8.5 added named profiles.
  minimumVersions: ['0.8.5'],
  // Permissions apply to the whole process, so each chat runs its own mcode.
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypassPermissions' },
    reopenReportsEnforcedMode: true,
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    inPrivateFolder: true,
    listsOnDemand: true,
    listsCommandsInChatFolder: true,
    persistsOnPrompt: true
  },
  modelConfigFiles: ({ env }) =>
    env.MINIMAX_DATA_DIR ? [join(env.MINIMAX_DATA_DIR, 'config.yaml')] : [],
  instructions: deliverAppendSystemPromptFileInstructions,
  compaction: true,
  keepsEverySession: true,
  resumePreference: 'resume',
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['minimax-code'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) => {
      const resume = resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['--session', '--resume']
      })
      if (resume?.target) {
        return { target: resume.target.trim() || null }
      }
      if (args.includes('--session')) {
        return { target: null, opensPicker: true }
      }
      // `mcode exec --continue --cwd` can resume outside the terminal's directory.
      return resume && !args.some((arg) => arg === '--cwd' || arg.startsWith('--cwd='))
        ? { target: null, scope: 'cwd' }
        : resume
    }
  }
}
