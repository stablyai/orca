// Kept out of acp/, which the agents listed here import. Renaming this folder changes desktop module order.

import { join } from 'node:path'
import { GROK_ACP_DIALECT } from '../acp/acp-dialects/grok-dialect'
import { OMP_ACP_DIALECT } from '../acp/acp-dialects/omp-dialect'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp/acp-dialects/opencode-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { openCodeAcpAccountBinding } from '../opencode/accounts/opencode-structured-account-home'
import { noteProfileSignIn } from '../managed-data-accounts/profile-sign-in-marks'
import { scrubOpenCodeAcpEnvironment } from '../opencode/acp/opencode-acp-environment'
import {
  compareAppVersions,
  hasReachedAppVersion
} from '#shared/app-lifecycle/identity/app-version'
import { agentCliMinimumVersion } from '../agent-launch/preflight/agent-cli-minimum-version'
import { readGrokModelCatalog } from '../acp/acp-dialects/grok-model-catalog'
import {
  OPENCODE_MODEL_LISTING_ARGS,
  parseOpenCodeModelListing
} from '../opencode/model-launch/opencode-model-catalog-listing'
import { openCodeModelConfigFiles } from '../opencode/model-launch/opencode-model-config-files'

import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import {
  loadGrokSkillRoots,
  loadOmpSkillRoots,
  loadOpenCodeSkillRoots
} from '../acp/launch/acp-skill-roots'
import {
  deliverGrokInstructions,
  deliverAppendSystemPromptInstructions,
  deliverOpenCodeInstructions
} from '../acp/launch/acp-instructions'

import { isGrokOfflineModelList } from '../grok/grok-offline-model-list'
import { GROK_SESSION_HISTORY } from '../grok/grok-session-history'
import { resolveGrokHomeDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { GROK_TRANSCRIPT_IMPORT } from '../grok/grok-transcript-import'
import { OPENCODE_SESSION_HISTORY } from '../opencode/transcripts/opencode-session-history'
import { OPENCODE_TRANSCRIPT_IMPORT } from '../opencode/transcripts/opencode-transcript-import'
import { assertOpenCodeCopyUsesLocalStore } from '#shared/agent-launch/startup/opencode-launch-command'
import { ompAgentDir, ompDefaultAgentDir, readOmpMcpServers } from '../omp/omp-mcp-servers'
import { OMP_SESSION_HISTORY } from '../omp/omp-session-history'
import { OMP_TRANSCRIPT_IMPORT } from '../omp/omp-transcript-import'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../antigravity/acp/antigravity-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../copilot/copilot-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../kimi/kimi-acp-launch-spec'
import { CURSOR_LAUNCH_SPEC } from '../cursor/cursor-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../hermes/hermes-acp-launch-spec'
import { KIRO_LAUNCH_SPEC } from '../kiro/kiro-acp-launch-spec'
import { GOOSE_LAUNCH_SPEC } from '../goose/goose-acp-launch-spec'
import { AUGGIE_LAUNCH_SPEC } from '../auggie/auggie-acp-launch-spec'
import { KILO_LAUNCH_SPEC } from '../kilo/kilo-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../mimo/mimo-acp-launch-spec'
import { MINIMAX_CODE_LAUNCH_SPEC } from '../minimax-code/minimax-code-acp-launch-spec'
import { GEMINI_LAUNCH_SPEC } from '../gemini/gemini-acp-launch-spec'
import { DROID_LAUNCH_SPEC } from '../droid/droid-acp-launch-spec'
import { QWEN_CODE_LAUNCH_SPEC } from '../qwen-code/qwen-code-acp-launch-spec'
import { CLINE_LAUNCH_SPEC } from '../cline/cline-acp-launch-spec'
import { DEVIN_LAUNCH_SPEC } from '../devin/devin-acp-launch-spec'
import { CODEBUDDY_LAUNCH_SPEC } from '../codebuddy/codebuddy-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../dsh/dsh-acp-launch-spec'
import { QODER_CN_LAUNCH_SPEC } from '../qoder-cn/qoder-cn-acp-launch-spec'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { customAcpLaunchSpecFor } from '../acp/launch/custom-acp-launch-registry'
import {
  OPENCODE_MINIMUM_VERSIONS,
  OPENCODE2_MINIMUM_VERSIONS
} from '../acp/launch/acp-minimum-versions'

export const GROK_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'grok',
  command: 'grok',
  args: ({ fullAccess, pluginDirs }) => [
    'agent',
    ...(fullAccess ? ['--always-approve'] : []),
    ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    'stdio'
  ],
  // 2.0.25+ accepts `_meta.autoMode` on session/new, load, and resume; Full access stays `--always-approve`.
  sessionAutoPermission: { minimumVersion: '2.0.25', metaKey: 'autoMode' },
  env: { GROK_DISABLE_AUTOUPDATER: '1' },
  dialect: GROK_ACP_DIALECT,
  historyCatchUp: 'prompt-id',
  loginCommand: agentSessionSetupFor('grok')?.loginCommand ?? [],
  // Prefer the launch environment's API key, then cached sign-in; never prompt interactively.
  authMethod: ({ advertised, env }) =>
    readEnvironmentVariable(env, 'XAI_API_KEY')?.trim() && advertised.includes('xai.api_key')
      ? 'xai.api_key'
      : advertised.includes('cached_token')
        ? 'cached_token'
        : undefined,
  account: directoryAccountBinding('GROK_HOME', (homePath) => join(homePath, '.grok')),
  installDirectories: ({ env }) => {
    const grokHome = readEnvironmentVariable(env, 'GROK_HOME')
    return grokHome ? [join(grokHome, 'bin')] : []
  },
  // initialize's currentModelId is the user-level default every new session opens on.
  modelDiscovery: {
    kind: 'initialize',
    read: readGrokModelCatalog,
    isOfflineFallback: isGrokOfflineModelList,
    listingNamesConfiguredModel: true
  },
  // Without a working sign-in (e.g. a stale token) grok lists only Auto; signing in rewrites auth.json.
  // Picking a default in grok rewrites config.toml's models.default.
  modelConfigFiles: ({ env, homePath }) => [
    join(resolveGrokHomeDir(env, homePath), 'auth.json'),
    join(resolveGrokHomeDir(env, homePath), 'config.toml')
  ],
  skillRoots: loadGrokSkillRoots,
  instructions: deliverGrokInstructions,
  compaction: true,
  transcriptImport: GROK_TRANSCRIPT_IMPORT,
  sessionHistory: GROK_SESSION_HISTORY
}

// 1.x serves in-process; 2.x passes this environment to a private serve --stdio child.
function openCodeLaunchSpec(
  row: Pick<AcpLaunchSpec, 'agent' | 'command' | 'minimumVersions' | 'modelDiscovery'>
): AcpLaunchSpec {
  return {
    ...row,
    // `acp` always starts its own private server and refuses the terminal's `--standalone`.
    commandSettingArgs: (prefixArgs) => prefixArgs.filter((arg) => arg !== '--standalone'),
    // No bypass flag; full access approves permission requests individually.
    args: () => ['acp'],
    // 1.x cannot answer ACP questions; 2.x ignores this guard and negotiates form support.
    env: { OPENCODE_CLIENT: 'acp', OPENCODE_ENABLE_QUESTION_TOOL: 'false' },
    scrubEnvironment: (env, inherited) => scrubOpenCodeAcpEnvironment(env, inherited),
    dialect: OPENCODE_REACTIVE_ACP_DIALECT,
    historyCatchUp: 'user-message-id',
    loginCommand: agentSessionSetupFor(row.agent)?.loginCommand ?? [],
    account: openCodeAcpAccountBinding(),
    onAuthObserved: (signedIn, launch) => noteProfileSignIn(row.agent, launch.env, signedIn),
    installDirectories: ({ homePath }) => [join(homePath, '.opencode', 'bin')],
    modelConfigFiles: openCodeModelConfigFiles,
    // Its parser stays off the boot registry until a catalog reads config efforts.
    modelConfigEfforts: async (input) =>
      (
        await import('../opencode/model-launch/opencode-config-model-efforts')
      ).readOpenCodeConfigModelEfforts(input),
    skillRoots: loadOpenCodeSkillRoots,
    instructions: deliverOpenCodeInstructions,
    compaction: true,
    assertCopyLaunchArgs: assertOpenCodeCopyUsesLocalStore,
    transcriptImport: OPENCODE_TRANSCRIPT_IMPORT,
    sessionHistory: OPENCODE_SESSION_HISTORY
  }
}

const OPENCODE_LAUNCH_SPEC = openCodeLaunchSpec({
  agent: 'opencode',
  command: 'opencode',
  minimumVersions: OPENCODE_MINIMUM_VERSIONS,
  // 1.x lists via CLI; 2.x requires a disposable session.
  modelDiscovery: {
    kind: 'command',
    args: OPENCODE_MODEL_LISTING_ARGS,
    // 1.x starts its terminal on a model but takes no level with it.
    parse: (stdout) =>
      parseOpenCodeModelListing(stdout).map((model) => ({ ...model, terminalIgnoresEffort: true })),
    listingNamesConfiguredModel: false,
    // 2.x and later reject `--verbose`, and their listings omit providers that report after startup.
    supportsVersion: (version) => compareAppVersions(version, '2.0.0') < 0,
    otherReleasesListInSession: true
  }
})

// opencode2 is the installer's 2.x alias; both names share accounts and history.
const OPENCODE2_LAUNCH_SPEC = openCodeLaunchSpec({
  agent: 'opencode2',
  command: 'opencode2',
  minimumVersions: OPENCODE2_MINIMUM_VERSIONS,
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false }
})

const OMP_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'omp',
  command: 'omp',
  // Full access approves permission requests individually.
  args: ({ pluginDirs, model }) => [
    'acp',
    ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    ...(model ? ['--model', model] : [])
  ],
  // ACP takes listed provider/id values only; the CLI also resolves roles, fallbacks and :level.
  launchesWithModel: true,
  // Answering forms marks the session as having a UI, so `pty: true` bash would open a TUI
  // overlay ACP cannot draw and fail; OMP's own headless modes set this too.
  env: { PI_NO_PTY: '1' },
  dialect: OMP_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('omp')?.loginCommand ?? [],
  account: directoryAccountBinding('PI_CODING_AGENT_DIR', ompDefaultAgentDir),
  installDirectories: () => [],
  // First release verified to serve ACP.
  minimumVersions: ['17.0.5'],
  // CLI listings include disabled models; use a disposable session (OMP cannot delete sessions).
  // OMP applies config.yml and workspace settings in session/new and reports them in configOptions.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true,
    argsInSessionFolder: (folder, args) => [...args, '--session-dir', folder],
    // Earlier releases answer session/new while provider discovery still runs.
    waitsForEveryProvider: (version) => hasReachedAppVersion(version, '19.3.0')
  },
  // Custom providers live in models.yml; enabledModels and disabledProviders in config.yml.
  // The account binding always sets PI_CODING_AGENT_DIR.
  modelConfigFiles: ({ env }) => {
    const agentDir = ompAgentDir(env)
    return agentDir
      ? ['models.yml', 'models.yaml', 'config.yml', 'config.yaml'].map((name) =>
          join(agentDir, name)
        )
      : []
  },
  skillRoots: loadOmpSkillRoots,
  ownMcpServers: readOmpMcpServers,
  instructions: deliverAppendSystemPromptInstructions,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: OMP_TRANSCRIPT_IMPORT,
  sessionHistory: OMP_SESSION_HISTORY
}

export const ACP_LAUNCH_SPECS: readonly AcpLaunchSpec[] = [
  GROK_LAUNCH_SPEC,
  OPENCODE_LAUNCH_SPEC,
  OPENCODE2_LAUNCH_SPEC,
  OMP_LAUNCH_SPEC,
  ANTIGRAVITY_LAUNCH_SPEC,
  COPILOT_LAUNCH_SPEC,
  KIMI_LAUNCH_SPEC,
  CURSOR_LAUNCH_SPEC,
  HERMES_LAUNCH_SPEC,
  KIRO_LAUNCH_SPEC,
  GOOSE_LAUNCH_SPEC,
  AUGGIE_LAUNCH_SPEC,
  KILO_LAUNCH_SPEC,
  MIMO_LAUNCH_SPEC,
  MINIMAX_CODE_LAUNCH_SPEC,
  GEMINI_LAUNCH_SPEC,
  DROID_LAUNCH_SPEC,
  QWEN_CODE_LAUNCH_SPEC,
  CLINE_LAUNCH_SPEC,
  DEVIN_LAUNCH_SPEC,
  CODEBUDDY_LAUNCH_SPEC,
  DSH_LAUNCH_SPEC,
  QODER_CN_LAUNCH_SPEC
]

export function acpLaunchSpecFor(agent: string): AcpLaunchSpec | null {
  return ACP_LAUNCH_SPECS.find((spec) => spec.agent === agent) ?? customAcpLaunchSpecFor(agent)
}

/** Whether its chats' commands all run in one process, with one environment. */
export const sharesToolProcess = (agent: string): boolean =>
  acpLaunchSpecFor(agent)?.sharedToolProcess !== undefined

/** True when the CLI meets the agent's launch floor and failed only Auto's higher version gate. */
export function acpAutoVersionFallbackAllowed(
  agent: string,
  installed: string,
  minimum: string
): boolean {
  const spec = acpLaunchSpecFor(agent)
  const autoMinimum =
    spec?.permissionModeConfig?.minimumVersion ?? spec?.sessionAutoPermission?.minimumVersion
  if (!spec || !autoMinimum || minimum !== autoMinimum) {
    return false
  }
  const launchMinimum = agentCliMinimumVersion(installed, spec.minimumVersions ?? [])
  return launchMinimum === null || compareAppVersions(installed, launchMinimum) >= 0
}
