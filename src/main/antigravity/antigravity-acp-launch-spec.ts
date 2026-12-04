// Every Antigravity chat runs `agy acp`: on agy's own home and login for a Google account, or on a
// home Orca owns (`--gemini-dir`) for any other method, and for chats Orca's retired server started.

import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpSessionModelDiscovery } from '../acp/discovery/acp-model-discovery-policy'
import {
  antigravityAgyOrcaHomeRevision,
  antigravityChatRunsOnAgyHome,
  captureAntigravityAgyAuthSnapshot,
  clearAntigravityAgySignedInProof,
  noteAntigravityAgySignedIn,
  onAntigravityAgyOrcaHomeChanged,
  savedChatAuthIsPersonal,
  savedChatAuthOverridesAgyHost,
  savedChatAuthUsesAgyLogin
} from './antigravity-chat-route'
import { windowsLocalAppDataBinDirectories } from '../acp/launch/acp-windows-install-directories'
import {
  ANTIGRAVITY_ACP_DIALECT,
  ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
} from '../acp/acp-dialects/antigravity-dialect'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  agyOrcaHomeArgs,
  antigravityAgyOrcaAccount,
  antigravityAgyOrcaAccountHome,
  antigravityLegacyOrcaAccount,
  antigravityOrcaHomeFolder,
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  prepareAntigravityOverrideAuth
} from './antigravity-agy-orca-home'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT } from './antigravity-transcript-import'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deliverAntigravityInstructions } from '../acp/launch/acp-instructions'
import { scrubAgyOrcaHomeEnvironment } from './antigravity-agy-orca-home-environment'
import { scrubAntigravityAcpEnvironment } from './antigravity-acp-environment-sanitizer'
import { clearAntigravityNonGoogleAcpAuthState } from './antigravity-acp-auth-state'
import { ANTIGRAVITY_LAUNCH_GATE } from './antigravity-chat-account'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectSharedServerRevision,
  onAgySharedServersRetire
} from './agy-direct-login-revision'
import { reconcileAgyDirectLoginFromDisk } from './agy-login-store-snapshot'
import { antigravityBillingAccountId } from './agy-usage-limit-accounts'
import { restoreSelectedAntigravityAccount } from './native-account-launch'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '../../shared/agent-session/options/launch/agent-session-option-agent-args'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityChatNamingHome } from './antigravity-chat-naming-home'
import { observeAntigravityChildSessions } from './antigravity-child-session-observer'
import { AGY_CONVERSATION_BACKEND } from './agy-conversation-backend'
import {
  AGY_SKIP_PERMISSIONS_FLAG,
  ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION,
  antigravityHostAccountHome,
  isAntigravityHostAccountHome
} from './antigravity-host-acp'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  antigravityOwnPermissionGrantsFullAccess,
  resolveAntigravityUserLaunchArgs
} from './antigravity-cli-settings'
import { resolveAntigravityProcessCwd } from './antigravity-process-cwd'
import { publishAntigravitySessionToolEnv } from './antigravity-session-tool-env'

// Chats and terminals share agy's conversation store when a chat runs the host's `agy acp`. A bare
// `-c` is not refused: managed chats live elsewhere, so it would block agy for every Chat user.
const ANTIGRAVITY_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['antigravity'],
  rowSessionId: (link) => link.handle.nativeId,
  // agy parses Go flags, so a single dash and `--flag=value` spell the same option.
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['--conversation', '-conversation']
    })
}

// An alternate-case updater flag on Windows would shadow the configured uppercase entry. A
// GEMINI_API_KEY is left alone: agy uses it only where its own settings pick a key provider.
function scrubAgyHostEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv
): string[] {
  if (process.platform !== 'win32') {
    return []
  }
  const removed = [...new Set([...Object.keys(env), ...Object.keys(inherited)])].filter(
    (key) =>
      key.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE' && key !== 'AGY_CLI_DISABLE_AUTO_UPDATE'
  )
  for (const key of removed) {
    delete env[key]
  }
  return removed
}

// A session lists what a chat is offered; `agy models` can return a shorter fallback list. Its
// session request reads agy's login (a locked Linux keyring raises an unlock prompt), so only an
// Antigravity picker starts it, never startup or settings warm-up.
function agySessionModelDiscovery(pinnedHome?: string): AcpSessionModelDiscovery {
  return {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    createSessionFolder: agyDiscoveryFolder,
    argsInSessionFolder: async (folder, args, env) => {
      const kept = removeAgentArgOption(
        'antigravity',
        args,
        [
          '--gemini-dir',
          '--gemini_dir',
          '-gemini-dir',
          '-gemini_dir',
          '--app-data-dir',
          '--app_data_dir',
          '-app-data-dir',
          '-app_data_dir'
        ],
        undefined,
        'required'
      )
      const homeArgs = await agyDiscoveryHomeArgs(
        folder,
        pinnedHome ?? join(antigravityUserHome(env), '.gemini')
      )
      kept.splice(agentArgTerminatorIndex('antigravity', kept), 0, ...homeArgs)
      return kept
    },
    // Its commands and skills differ per folder (`.agents/skills`), unlike its models.
    listsCommandsInChatFolder: true
  }
}

// agy on its own home uses agy's own Google login by default, and applies a saved API key or
// Agent Platform method in-memory via ACP `authenticate` so existing ~/.gemini chats follow it.
const ANTIGRAVITY_AGY_LAUNCH_SPEC = {
  agent: 'antigravity',
  command: 'agy',
  ignoreAgentCommandSetting: true,
  args: ({ fullAccess }) => ['acp', ...(fullAccess ? [AGY_SKIP_PERMISSIONS_FLAG] : [])],
  userLaunchArgs: (tokens, env, cwd) =>
    resolveAntigravityUserLaunchArgs(tokens, antigravityUserHome(env), process.platform, cwd),
  ownPermissionGrantsFullAccess: (env) => antigravityOwnPermissionGrantsFullAccess(env),
  // Match terminal and quota launches: a background updater steals focus on Windows (#27390)
  // and can replace agy mid-probe.
  env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
  processCwd: ({ cwd, env }) => resolveAntigravityProcessCwd(cwd, env),
  readsAntigravityChatAuth: true,
  scrubEnvironment: (env, inherited, auth) =>
    savedChatAuthOverridesAgyHost(auth)
      ? scrubAgyOrcaHomeEnvironment(env, inherited, auth)
      : [
          ...scrubAgyHostEnvironment(env, inherited),
          // A launch that resolved no saved method (naming, host probes) cannot know which
          // credentials agy may keep, so it keeps them all, as before the method was read here.
          ...(auth ? scrubAntigravityAcpEnvironment(env, inherited, auth) : [])
        ],
  dialect: { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
  dialectForAuth: (auth) =>
    savedChatAuthOverridesAgyHost(auth)
      ? ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
      : { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
  authMethod: ({ antigravityChatAuth }) =>
    savedChatAuthOverridesAgyHost(antigravityChatAuth) ? antigravityChatAuth.method : undefined,
  authMethodBeforeSession: true,
  authMethodUnavailableMessage:
    'Antigravity does not support the selected account type. Update Antigravity or change the account type in Settings.',
  captureAuthSnapshot: (launch) => captureAntigravityAgyAuthSnapshot(launch),
  onAuthObserved: (signedIn, launch) => {
    if (!launch.antigravityChatAuth || savedChatAuthIsPersonal(launch.antigravityChatAuth)) {
      if (signedIn) {
        noteAntigravityAgySignedIn(launch)
      } else {
        clearAntigravityAgySignedInProof()
      }
    }
  },
  loginCommand: agentSessionSetupFor('antigravity')?.loginCommand ?? [],
  modelDiscovery: agySessionModelDiscovery(),
  account: {
    pin: { accountHomeVariable: 'GEMINI_HOME' },
    resolve: async ({ launchEnv }) => antigravityHostAccountHome(antigravityUserHome(launchEnv)),
    environment: (home, env) => {
      if (!isAntigravityHostAccountHome(home)) {
        throw new Error("this chat runs on the host's agy")
      }
      return env
    },
    // An agy still on a previous account may have written its login back over the selected one
    // (#50100); API-key and Agent Platform overrides verify their credentials without touching it.
    prepare: async (env, config, assertCurrent, purpose, envToDelete) => {
      if (savedChatAuthOverridesAgyHost(config)) {
        return prepareAntigravityOverrideAuth(env, config, purpose)
      }
      if (savedChatAuthUsesAgyLogin(config)) {
        await clearAntigravityNonGoogleAcpAuthState(
          join(antigravityUserHome(env), '.gemini'),
          assertCurrent
        )
      }
      return restoreSelectedAntigravityAccount(env, envToDelete)
    }
  },
  minimumVersions: [ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION],
  installDirectories: ({ env, homePath }) => [
    ...(process.platform === 'win32'
      ? windowsLocalAppDataBinDirectories(env, homePath, 'agy')
      : []),
    join(homePath, '.local', 'bin')
  ],
  // agy has no full-access mode; its flag skips most checks and Orca answers the rest in full access.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'accept-edits',
      auto: 'auto',
      'full-access': 'default'
    },
    fullAccessAtLaunch: true,
    fullAccessAnswersRequests: true,
    checkAutoOffered: true
  },
  instructions: deliverAntigravityInstructions,
  // `agy` runs text after `/compact` as another turn, so leave compactionInstructions off.
  compaction: true,
  transcriptImport: ANTIGRAVITY_TRANSCRIPT_IMPORT,
  observeChildSessions: observeAntigravityChildSessions,
  sessionHistory: ANTIGRAVITY_SESSION_HISTORY,
  // Concurrent `agy acp` processes run crash-recovery against each other on the shared store;
  // strip the process-wide skip-permissions flag so mixed-mode chats share one server while Orca
  // enforces full-access per lease, and publish per-session tool caller identity on disk.
  sharedServer: { stripArgs: [AGY_SKIP_PERMISSIONS_FLAG] },
  sharedToolProcess: { publishSessionEnv: publishAntigravitySessionToolEnv },
  privateTempDirectory: true,
  // `session/load` replays the whole conversation, which the chat already holds.
  resumePreference: 'resume',
  conversationBackend: AGY_CONVERSATION_BACKEND,
  launchGate: ANTIGRAVITY_LAUNCH_GATE,
  // Saved accounts swap agy's one login, which Orca's homes share too, so the home can't tell them
  // apart; an Orca home on a key or gcloud runs on no saved account.
  launchAccount: {
    atLaunch: async () => {
      const selected = await AGY_HOST_SELECTION.atLaunch()
      if (selected === '') {
        await reconcileAgyDirectLoginFromDisk()
      }
      return selected
    },
    current: AGY_HOST_SELECTION.current,
    target: AGY_HOST_SELECTION.target,
    spawned: AGY_HOST_SELECTION.spawned,
    directLoginRevision: agyDirectSharedServerRevision,
    onSharedServersRetire: onAgySharedServersRetire,
    usedBy: (launch) =>
      !launch.antigravityChatAuth || savedChatAuthUsesAgyLogin(launch.antigravityChatAuth),
    launchedId: (launch, accountKey) =>
      antigravityBillingAccountId(launch.antigravityChatAuth, accountKey, true)
  },
  keepsEverySession: true
} satisfies AcpLaunchSpec

// agy on a home Orca owns: the saved method's settings.json and credential, apart from agy's own
// settings. agy's Google login still serves it (shared keyring, or a copy of its login file).
const ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC: AcpLaunchSpec = {
  ...ANTIGRAVITY_AGY_LAUNCH_SPEC,
  readsAntigravityChatAuth: true,
  dialectForAuth: undefined,
  authMethod: undefined,
  authMethodBeforeSession: undefined,
  onAuthObserved: (signedIn, launch) => {
    if (!launch.antigravityChatAuth || savedChatAuthUsesAgyLogin(launch.antigravityChatAuth)) {
      if (signedIn) {
        noteAntigravityAgySignedIn(launch)
      } else {
        clearAntigravityAgySignedInProof()
      }
    }
  },
  launchAccount: {
    ...ANTIGRAVITY_AGY_LAUNCH_SPEC.launchAccount,
    launchedId: (launch, accountKey) =>
      antigravityBillingAccountId(launch.antigravityChatAuth, accountKey, false)
  },
  scrubEnvironment: scrubAgyOrcaHomeEnvironment,
  dialect: ANTIGRAVITY_AGY_ORCA_HOME_DIALECT,
  account: antigravityAgyOrcaAccount
}

/** The Orca-home spec for one home: agy is pointed at it on every launch. */
function agyOrcaHomeSpec(home: AgentSessionAccountHome): AcpLaunchSpec | null {
  const folder = antigravityOrcaHomeFolder(home)
  if (!folder) {
    return null
  }
  return {
    ...ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC,
    modelDiscovery: agySessionModelDiscovery(requireLegacyAgentSessionAccountHome(home).path),
    account:
      folder === ANTIGRAVITY_AGY_CHAT_HOME_FOLDER
        ? antigravityAgyOrcaAccount
        : antigravityLegacyOrcaAccount,
    args: (options) => [...ANTIGRAVITY_AGY_LAUNCH_SPEC.args(options), ...agyOrcaHomeArgs(home)]
  }
}

export const ANTIGRAVITY_LAUNCH_SPEC = {
  ...ANTIGRAVITY_AGY_LAUNCH_SPEC,
  textTaskHome: (chatHome, folder) =>
    antigravityChatNamingHome(ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC, chatHome, folder),
  hostBackend: {
    spec: ANTIGRAVITY_AGY_LAUNCH_SPEC,
    pins: (home) => isAntigravityHostAccountHome(home) || antigravityOrcaHomeFolder(home) !== null,
    ownLogin: isAntigravityHostAccountHome,
    followsSelectionBeforeFirstTurn: true,
    specFor: agyOrcaHomeSpec,
    otherSpecs: [ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC],
    // The saved method alone picks the home, so nothing here waits on agy.
    select: async (input) =>
      antigravityChatRunsOnAgyHome(input.settings.antigravityChatAuth)
        ? antigravityHostAccountHome(input.homePath)
        : antigravityAgyOrcaAccountHome(input.stateDirectory),
    // A key coming or going decides whether key chats and their listings run.
    selectionRevision: antigravityAgyOrcaHomeRevision,
    onSelectionChanged: onAntigravityAgyOrcaHomeChanged
  }
} satisfies AcpLaunchSpec
