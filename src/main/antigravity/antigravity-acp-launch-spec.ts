// Every Antigravity chat runs `agy acp`: on agy's own home and login for a Google account, or on a
// home Orca owns (`--gemini-dir`) for any other method, and for chats Orca's retired server started.

import { forceFileStorage, hostEnv } from './agy-discovery-home'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { agyLaunchHome, profileAcpSpec, profileHome } from './profiles/antigravity-profile-session'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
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
import { forgetReconcileCacheEntry } from './antigravity-transcript-reconcile-cache'
import { ANTIGRAVITY_ACCOUNT_TYPE_UNSUPPORTED } from '../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deliverAntigravityInstructions } from '../acp/launch/acp-instructions'
import { antigravityOrcaHostSessionMeta } from './antigravity-orca-host-prompt'
import { scrubAgyOrcaHomeEnvironment } from './antigravity-agy-orca-home-environment'
import { ANTIGRAVITY_LAUNCH_GATE } from './antigravity-chat-account'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import * as direct from './agy-direct-login-revision'
import { reconcileAgyDirectLoginFromDisk } from './agy-login-store-snapshot'
import { antigravityBillingAccountId } from './agy-usage-limit-accounts'
import { restoreSelectedAntigravityAccount } from './native-account-launch'
import { agyHomeAuthFilePaths } from './agy-non-google-auth'
import { clearStaleAgyOverrideAuthState } from './agy-acp-auth-state'
import { agySessionModelDiscovery } from './agy-session-model-discovery'
import { antigravityChatNamingHome } from './antigravity-chat-naming-home'
import { observeAntigravityChildSessions } from './antigravity-child-session-observer'
import { AGY_CONVERSATION_BACKEND } from './agy-conversation-backend'
import * as host from './antigravity-host-acp'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  antigravityOwnPermissionGrantsFullAccess,
  readAntigravityConfiguredModel,
  resolveAntigravityUserLaunchArgs
} from './antigravity-cli-settings'
import { resolveAntigravityProcessCwd } from './antigravity-process-cwd'
import { readAntigravityOwnHttpMcpServers } from './antigravity-own-mcp-servers'
import { ANTIGRAVITY_SESSION_STORE_HOOKS } from './antigravity-session-store-hooks'
import { classifyAntigravityAuthError } from './antigravity-oauth-network-error'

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
const discovery = agySessionModelDiscovery()
const ANTIGRAVITY_AGY_LAUNCH_SPEC = {
  agent: 'antigravity',
  command: 'agy',
  args: ({ fullAccess, additionalDirs = [] }) => [
    'acp',
    ...(fullAccess ? [host.AGY_SKIP_PERMISSIONS_FLAG] : []),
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
      const observe = signedIn ? noteAntigravityAgySignedIn : clearAntigravityAgySignedInProof
      observe(launch)
    }
  },
  classifyAuthError: classifyAntigravityAuthError,
  loginCommand: agentSessionSetupFor('antigravity')?.loginCommand ?? [],
  modelDiscovery: {
    ...discovery,
    async argsInSessionFolder(folder, args, env, options = {}) {
      const result = await discovery.argsInSessionFolder!(folder, args, hostEnv(env), options)
      forceFileStorage(env)
      return result
    }
  },
  modelConfigFiles: ({ env, homePath }) =>
    agyHomeAuthFilePaths(antigravityUserHome(env) || homePath, env),
  account: {
    pin: { accountHomeVariable: 'GEMINI_HOME' },
    resolve: async ({ launchEnv }) =>
      host.antigravityHostAccountHome(antigravityUserHome(launchEnv)),
    environment: (home, env) => {
      if (!host.isAntigravityHostAccountHome(home)) {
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
      if (agyProfileRoutingEnabled()) {
        return savedChatAuthIsPersonal(config) ? { key: '', target: '' } : undefined
      }
      if (purpose !== 'listing') {
        await clearStaleAgyOverrideAuthState(env, config, envToDelete)
      }
      return restoreSelectedAntigravityAccount(env, envToDelete, invocation)
    }
  },
  minimumVersions: [host.ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION],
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
    (await import('./antigravity-transcript-reconcile')).reconcileAntigravityTranscriptHistory(
      input
    ),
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
      const selected = await AGY_HOST_SELECTION.atLaunch()
      if (selected === '') {
        await reconcileAgyDirectLoginFromDisk()
      }
      return selected
    },
    current: AGY_HOST_SELECTION.current,
    target: AGY_HOST_SELECTION.target,
    spawned: AGY_HOST_SELECTION.spawned,
    directLoginRevision: direct.agyDirectSharedServerRevision,
    onSharedServersRetire: direct.onAgySharedServersRetire,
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
  dialectForAuth: undefined,
  authMethod: undefined,
  authMethodBeforeSession: undefined,
  onAuthObserved: (signedIn, launch) => {
    if (!launch.antigravityChatAuth || savedChatAuthUsesAgyLogin(launch.antigravityChatAuth)) {
      const observe = signedIn ? noteAntigravityAgySignedIn : clearAntigravityAgySignedInProof
      observe(launch)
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
  const profile = profileHome(home)
  if (profile) {
    const spec = profileAcpSpec(ANTIGRAVITY_AGY_LAUNCH_SPEC, profile)
    return agyProfileRoutingEnabled()
      ? { ...spec, modelDiscovery: agySessionModelDiscovery(profile) }
      : spec
  }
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
  textTaskHome: (chatHome, folder) => {
    const profile = profileHome(chatHome)
    return profile
      ? {
          home: chatHome,
          spec: profileAcpSpec(ANTIGRAVITY_AGY_LAUNCH_SPEC, profile, folder),
          admits: async () => true
        }
      : antigravityChatNamingHome(ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC, chatHome, folder)
  },
  hostBackend: {
    spec: ANTIGRAVITY_AGY_LAUNCH_SPEC,
    pins: (home) =>
      !!profileHome(home) ||
      host.isAntigravityHostAccountHome(home) ||
      antigravityOrcaHomeFolder(home) !== null,
    ownLogin: host.isAntigravityHostAccountHome,
    followsSelectionBeforeFirstTurn: true,
    specFor: agyOrcaHomeSpec,
    otherSpecs: [ANTIGRAVITY_AGY_ORCA_HOME_LAUNCH_SPEC],
    select: async (input) =>
      antigravityChatRunsOnAgyHome(input.settings.antigravityChatAuth)
        ? host.antigravityHostAccountHome(input.homePath)
        : antigravityAgyOrcaAccountHome(input.stateDirectory),
    launchHome: agyLaunchHome,
    // A key coming or going decides whether key chats and their listings run.
    selectionRevision: antigravityAgyOrcaHomeRevision,
    onSelectionChanged: onAntigravityAgyOrcaHomeChanged
  }
} satisfies AcpLaunchSpec
