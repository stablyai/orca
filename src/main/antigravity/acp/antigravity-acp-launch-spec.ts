// Every Antigravity chat runs `agy acp`: on agy's own home and login for a Google account, or on a
// home Orca owns (`--gemini-dir`) for any other method, and for chats Orca's retired server started.

import { privateChatAccount } from '../profiles/antigravity-profile-session'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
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
} from '../chat/antigravity-chat-route'
import { windowsLocalAppDataBinDirectories } from '../../acp/launch/acp-windows-install-directories'
import {
  ANTIGRAVITY_ACP_DIALECT,
  ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
} from '../../acp/acp-dialects/antigravity-dialect'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  agyOrcaHomeArgs,
  antigravityAgyOrcaAccount,
  antigravityAgyOrcaAccountHome,
  antigravityLegacyOrcaAccount,
  antigravityOrcaHomeFolder,
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  prepareAntigravityOverrideAuth
} from '../orca-home/antigravity-agy-orca-home'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT } from '../transcripts/antigravity-transcript-import'
import { forgetReconcileCacheEntry } from '../transcripts/antigravity-transcript-reconcile-cache'
import { ANTIGRAVITY_ACCOUNT_TYPE_UNSUPPORTED } from '../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { agentSessionSetupFor } from '../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deliverAntigravityInstructions } from '../../acp/launch/acp-instructions'
import { antigravityOrcaHostSessionMeta } from './antigravity-orca-host-prompt'
import { scrubAgyOrcaHomeEnvironment } from '../orca-home/antigravity-agy-orca-home-environment'
import { ANTIGRAVITY_LAUNCH_GATE } from '../chat/antigravity-chat-account'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import {
  agyDirectSharedServerRevision,
  onAgySharedServersRetire
} from '../login/agy-direct-login-revision'
import { reconcileAgyDirectLoginFromDisk } from '../login/agy-login-store-snapshot'
import { antigravityBillingAccountId } from '../accounts/agy-usage-limit-accounts'
import { restoreSelectedAntigravityAccount } from '../accounts/native-account-launch'
import { agyHomeAuthFilePaths } from '../login/agy-non-google-auth'
import { clearStaleAgyOverrideAuthState } from './agy-acp-auth-state'
import { agySessionModelDiscovery } from './agy-session-model-discovery'
import { antigravityChatNamingHome } from '../chat/antigravity-chat-naming-home'
import { observeAntigravityChildSessions } from '../subagents/antigravity-child-session-observer'
import { AGY_CONVERSATION_BACKEND } from '../sessions/agy-conversation-backend'
import {
  AGY_SKIP_PERMISSIONS_FLAG,
  ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION,
  antigravityHostAccountHome,
  isAntigravityHostAccountHome
} from './antigravity-host-acp'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import {
  antigravityOwnPermissionGrantsFullAccess,
  readAntigravityConfiguredModel,
  resolveAntigravityUserLaunchArgs
} from '../orca-home/antigravity-cli-settings'
import { resolveAntigravityProcessCwd } from './antigravity-process-cwd'
import { readAntigravityOwnHttpMcpServers } from '../orca-home/antigravity-own-mcp-servers'
import { ANTIGRAVITY_SESSION_STORE_HOOKS } from '../sessions/antigravity-session-store-hooks'
import { observeAntigravityTurnRetries } from '../transcripts/antigravity-turn-retries'
import { classifyAntigravityAuthError } from '../login/antigravity-oauth-network-error'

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

// agy on its own home uses its own Google login by default and a saved API key or Agent Platform
// method via ACP `authenticate`, which agy persists, so a Google chat clears it before launch.
const ANTIGRAVITY_AGY_LAUNCH_SPEC = {
  agent: 'antigravity',
  command: 'agy',
  args: ({ fullAccess, additionalDirs = [] }) => [
    'acp',
    ...(fullAccess ? [AGY_SKIP_PERMISSIONS_FLAG] : []),
    ...additionalDirs.flatMap((dir) => ['--add-dir', dir])
  ],
  userLaunchArgs: (tokens, env, cwd) =>
    resolveAntigravityUserLaunchArgs(tokens, antigravityUserHome(env), process.platform, cwd),
  ownPermissionGrantsFullAccess: (env) => antigravityOwnPermissionGrantsFullAccess(env),
  // Google sign-in (personal or Enterprise) shares agy's login and CLI model setting across homes.
  configuredModel: (env, auth) =>
    !auth || savedChatAuthUsesAgyLogin(auth)
      ? readAntigravityConfiguredModel(env)
      : Promise.resolve(undefined),
  configuredModelNamesEffort: true,
  // Match terminal and quota launches: a background updater steals focus on Windows (#27390)
  // and can replace agy mid-probe.
  env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
  processCwd: ({ cwd, env }) => resolveAntigravityProcessCwd(cwd, env),
  readsAntigravityChatAuth: true,
  scrubEnvironment: (env, inherited, auth) =>
    savedChatAuthOverridesAgyHost(auth)
      ? scrubAgyOrcaHomeEnvironment(env, inherited, auth)
      : scrubAgyHostEnvironment(env, inherited),
  dialect: { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
  dialectForAuth: (auth) =>
    savedChatAuthOverridesAgyHost(auth)
      ? ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
      : { ...ANTIGRAVITY_ACP_DIALECT, signInAccount: 'system' },
  authMethod: ({ antigravityChatAuth }) =>
    savedChatAuthOverridesAgyHost(antigravityChatAuth) ? antigravityChatAuth.method : undefined,
  authMethodBeforeSession: true,
  authMethodUnavailableMessage: ANTIGRAVITY_ACCOUNT_TYPE_UNSUPPORTED,
  captureAuthSnapshot: (launch) => captureAntigravityAgyAuthSnapshot(launch),
  onAuthObserved: (signedIn, launch) => {
    if (!launch.antigravityChatAuth || savedChatAuthIsPersonal(launch.antigravityChatAuth)) {
      if (signedIn) {
        noteAntigravityAgySignedIn(launch)
      } else {
        clearAntigravityAgySignedInProof(launch)
      }
    }
  },
  classifyAuthError: classifyAntigravityAuthError,
  observeTurnRetries: observeAntigravityTurnRetries,
  loginCommand: agentSessionSetupFor('antigravity')?.loginCommand ?? [],
  modelDiscovery: agySessionModelDiscovery(),
  modelConfigFiles: ({ env, homePath }) =>
    agyHomeAuthFilePaths(antigravityUserHome(env) || homePath, env),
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
    prepare: async (env, config, _assertCurrent, purpose, envToDelete, invocation) => {
      if (savedChatAuthOverridesAgyHost(config)) {
        return prepareAntigravityOverrideAuth(env, config, purpose)
      }
      if (purpose === 'listing' && privateAntigravityAccountsEnabled()) {
        return
      }
      if (purpose !== 'listing') {
        const account = await privateChatAccount(env, envToDelete)
        if (account && 'key' in account && account.key) {
          return account
        }
        await clearStaleAgyOverrideAuthState(env, config, envToDelete)
        if (account) {
          return account
        }
      }
      return restoreSelectedAntigravityAccount(env, envToDelete, invocation)
    }
  },
  minimumVersions: [ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION],
  installDirectories: ({ env, homePath }) => [
    ...(process.platform === 'win32'
      ? windowsLocalAppDataBinDirectories(env, homePath, 'agy')
      : []),
    join(homePath, '.gemini', 'bin'),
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
  // Sent on session/new only; acpSessionOpenFields drops resolved antigravity.systemPrompt on reopen (#53195).
  resolveSessionMeta: async ({ initialized }) => antigravityOrcaHostSessionMeta(initialized),
  ownMcpServers: readAntigravityOwnHttpMcpServers,
  directBridgedMcp: true,
  // `agy` runs text after `/compact` as another turn, so leave compactionInstructions off.
  compaction: true,
  reconcileAtRestHistory: async (input) =>
    (
      await import('../transcripts/antigravity-transcript-reconcile')
    ).reconcileAntigravityTranscriptHistory(input),
  forgetAtRestHistory: forgetReconcileCacheEntry,
  transcriptImport: ANTIGRAVITY_TRANSCRIPT_IMPORT,
  observeChildSessions: observeAntigravityChildSessions,
  sessionHistory: ANTIGRAVITY_SESSION_HISTORY,
  // Each Antigravity chat runs its own `agy acp` process with an isolated `--app-data-dir` slot.
  ...ANTIGRAVITY_SESSION_STORE_HOOKS,
  privateTempDirectory: true,
  // `session/load` replays the whole conversation, which the chat already holds.
  resumePreference: 'resume',
  conversationBackend: AGY_CONVERSATION_BACKEND,
  launchGate: ANTIGRAVITY_LAUNCH_GATE,
  // Saved accounts swap agy's one login, which Orca's homes share too, so the home can't tell them
  // apart; an Orca home on a key or gcloud runs on no saved account.
  launchAccount: {
    atLaunch: async () => {
      // Private chats first need the resolved environment to know whether they use the vault.
      const selected = privateAntigravityAccountsEnabled()
        ? AGY_HOST_SELECTION.current()
        : await AGY_HOST_SELECTION.atLaunch()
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
        clearAntigravityAgySignedInProof(launch)
      }
    }
  },
  launchAccount: {
    ...ANTIGRAVITY_AGY_LAUNCH_SPEC.launchAccount,
    launchedId: (launch, accountKey) =>
      antigravityBillingAccountId(launch.antigravityChatAuth, accountKey, false)
  },
  scrubEnvironment: (env, inherited, auth) =>
    savedChatAuthIsPersonal(auth)
      ? scrubAgyHostEnvironment(env, inherited)
      : scrubAgyOrcaHomeEnvironment(env, inherited, auth),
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
