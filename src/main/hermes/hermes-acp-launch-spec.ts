import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import {
  getHermesHome,
  resolveDefaultHermesHome,
  resolveHermesActiveProfileHome
} from './hermes-default-home'
import { HERMES_TRANSCRIPT_IMPORT } from './hermes-transcript-import'
import {
  HERMES_PROFILE_NAME,
  hermesProfileRoot,
  parseHermesProfileFlag
} from '../../shared/agent-launch/startup/hermes-profile'
import { hermesProfileIsLive } from '../../shared/hermes/hermes-active-profile-home'
import {
  hermesArgumentsProfile,
  liveHermesProfileHome,
  warnHermesProfileOnce
} from './hermes-arguments-profile'
import { deliverHermesInstructions } from '../acp/launch/acp-instructions'
import { hermesSessionEnvGap, publishHermesSessionToolEnv } from './hermes-session-tool-env'

// Chats and terminals share the profile's session store; `--resume` also takes a session title.
const HERMES_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['hermes'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

const hermesHome = (homePath: string, env: NodeJS.ProcessEnv) =>
  resolveDefaultHermesHome({ homeDir: homePath, env })

/** The profile home the Arguments' -p selects if it is live; otherwise the home bare `hermes` runs. */
async function resolveHermesChatProfileHome(
  home: string,
  args: () => readonly string[]
): Promise<string> {
  const profile = hermesArgumentsProfile(args)
  const root = hermesProfileRoot(home)
  if (profile === 'default') {
    // A root HERMES_HOME follows a sticky named profile again; only argv could pick the root.
    const runs = await resolveHermesActiveProfileHome(root)
    if (runs !== root) {
      warnHermesProfileOnce(
        `[hermes] chats run the sticky profile at ${runs}, not the default one Hermes' Arguments select. Switch with: hermes profile use default`
      )
    }
    return runs
  }
  // Hermes skips its own liveness check for a home inside profiles/, and would rebuild a deleted one.
  const named = profile === null ? null : await liveHermesProfileHome(root, profile)
  return named ?? resolveHermesActiveProfileHome(home)
}

// Pin the profile Hermes runs now, so a later `hermes profile use` or Arguments edit cannot move a
// chat to another store. Legacy root pins keep the existing Hermes launch behavior.
function hermesAccountBinding(): AcpAccountBinding {
  const root = directoryAccountBinding('HERMES_HOME', hermesHome)
  return {
    ...root,
    resolve: async (input) => {
      const home = await root.resolve(input)
      if (!isLegacyAgentSessionAccountHome(home)) {
        return home
      }
      const profile = input.hermesProfile
      if (profile === undefined) {
        return {
          ...home,
          path: await resolveHermesChatProfileHome(home.path, input.launchArgs ?? (() => []))
        }
      }
      if (!HERMES_PROFILE_NAME.test(profile)) {
        throw new Error('Invalid Hermes profile name.')
      }
      const rootPath = hermesProfileRoot(home.path)
      const path = profile === 'default' ? rootPath : join(rootPath, 'profiles', profile)
      const exists =
        profile === 'default'
          ? await stat(path).then(
              (entry) => entry.isDirectory(),
              () => false
            )
          : await hermesProfileIsLive(path)
      if (!exists) {
        throw new Error(`Hermes profile '${profile}' does not exist on this computer.`)
      }
      return { ...home, path, hermesProfile: profile }
    },
    commandPrefix: (home, { command, prefixArgs, explicitCommand }) => {
      if (!isLegacyAgentSessionAccountHome(home) || home.hermesProfile === undefined) {
        return prefixArgs
      }
      if (explicitCommand && !/^hermes(?:\.exe|\.cmd|\.bat)?$/i.test(basename(command))) {
        throw new Error('A bot profile requires the Hermes command itself rather than a wrapper.')
      }
      const profile = home.hermesProfile
      const selected = parseHermesProfileFlag(prefixArgs)
      if (selected !== null && selected !== profile) {
        throw new Error('The Hermes command selects a different profile than this chat.')
      }
      // In particular, a root HERMES_HOME alone follows active_profile.
      return selected === null ? ['-p', profile, ...prefixArgs] : prefixArgs
    }
  }
}

export const HERMES_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'hermes',
  command: 'hermes',
  // No bypass flag: Hermes freezes launch flags into the session, so full access answers requests.
  args: () => ['acp'],
  env: {},
  // Bare `--version` checks for updates over the network first.
  versionArgs: ['acp'],
  dialect: HERMES_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('hermes')?.loginCommand ?? [],
  account: hermesAccountBinding(),
  // The installers' command folders: ~/.local/bin, and the home's own bin on Windows.
  installDirectories: ({ env, homePath }) => [
    join(homePath, '.local', 'bin'),
    join(getHermesHome(env, homePath), 'bin')
  ],
  // 0.23.0 restored ACP after the gateway rewrite broke it.
  minimumVersions: ['0.23.0'],
  // Its modes only gate edits; command approvals follow the profile, so Orca answers them in full access.
  permissionModeConfig: {
    values: { ask: 'ask', 'accept-edits': 'workspace_session', 'full-access': 'session' },
    fullAccessAnswersRequests: true,
    // Hermes refuses every mode write mid-turn, even one that changes nothing.
    reopenReportsEnforcedMode: true
  },
  // Only a session lists models, and Hermes stores it at session/new without an ACP delete, so its
  // own CLI deletes the listing session once the process exits.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    discardSession: async ({ sessionId, runAgent }) => {
      await runAgent(['sessions', 'delete', '--yes', sessionId])
    }
  },
  // It lists config.yaml's providers and the ones .env holds keys for; the account binding always
  // sets HERMES_HOME to the profile the listing runs.
  modelConfigFiles: ({ env }) => {
    const home = env.HERMES_HOME?.trim()
    return home ? [join(home, 'config.yaml'), join(home, '.env')] : []
  },
  instructions: deliverHermesInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: HERMES_TRANSCRIPT_IMPORT,
  sessionHistory: HERMES_SESSION_HISTORY,
  keepsEverySession: true,
  // Tools run in the profile's gateway, which outlives the chat that started it and serves the rest.
  sharedToolProcess: {
    publishSessionEnv: publishHermesSessionToolEnv,
    sessionEnvGap: hermesSessionEnvGap
  }
}
