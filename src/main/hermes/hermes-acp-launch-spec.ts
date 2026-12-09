import { join } from 'node:path'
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
import { hermesProfileRoot } from '../../shared/agent-launch/startup/hermes-profile'
import { hermesArgumentsProfile, liveHermesProfileHome } from './hermes-arguments-profile'
import { deliverHermesInstructions } from '../acp/launch/acp-instructions'
import { publishHermesSessionToolEnv } from './hermes-session-tool-env'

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
    // `accountHomeArgs` names the root for Hermes, which would otherwise follow the sticky profile.
    return root
  }
  // Hermes skips its own liveness check for a home inside profiles/, and would rebuild a deleted one.
  const named = profile === null ? null : await liveHermesProfileHome(root, profile)
  return named ?? resolveHermesActiveProfileHome(home)
}

/** The one profile flag argv needs: a root `HERMES_HOME` follows the sticky profile, so the chat
 *  pinned there carries `-p default`. Read from the pin rather than the Arguments, so a later Arguments
 *  edit cannot move the chat, and a named pin gets no flag, which would re-home Hermes past it. */
function hermesRootProfileArgs(env: Readonly<Record<string, string>>): string[] {
  const pinned = env.HERMES_HOME?.trim()
  return pinned && hermesProfileRoot(pinned) === pinned ? ['-p', 'default'] : []
}

// Pin the profile Hermes runs now, so a later `hermes profile use` or Arguments edit cannot move a
// chat to another store. The root it pins is the default profile, which argv names for Hermes.
function hermesAccountBinding(): AcpAccountBinding {
  const root = directoryAccountBinding('HERMES_HOME', hermesHome)
  return {
    ...root,
    resolve: async (input) => {
      const home = await root.resolve(input)
      if (!isLegacyAgentSessionAccountHome(home)) {
        return home
      }
      return {
        ...home,
        path: await resolveHermesChatProfileHome(home.path, input.launchArgs ?? (() => []))
      }
    }
  }
}

export const HERMES_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'hermes',
  command: 'hermes',
  // No bypass flag: Hermes freezes launch flags into the session, so full access answers requests.
  args: () => ['acp'],
  accountHomeArgs: hermesRootProfileArgs,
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
  sharedToolProcess: { publishSessionEnv: publishHermesSessionToolEnv }
}
