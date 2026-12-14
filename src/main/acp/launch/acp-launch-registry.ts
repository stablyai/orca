import { join } from 'node:path'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { directoryAccountBinding } from './acp-account-binding'
import { openCodeAcpAccountBinding } from '../../opencode/accounts/opencode-structured-account-home'
import {
  activeSharedOpenCodeAccountId,
  cachedActiveSharedOpenCodeAccountId,
  claimOpenCodeProfileProcess,
  noteOpenCodeAuthObserved
} from '../../managed-data-accounts/opencode-account-runtime'
import { profileOfDataHome } from '../../managed-data-accounts/profile-sign-in-marks'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { resolve } from 'node:path'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { isSharedOpenCodeAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { scrubOpenCodeAcpEnvironment } from '../../opencode/acp/opencode-acp-environment'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { agentCliMinimumVersion } from '../../agent-launch/preflight/agent-cli-minimum-version'
import { readGrokModelCatalog } from '../acp-dialects/grok-model-catalog'
import {
  OPENCODE_MODEL_LISTING_ARGS,
  parseOpenCodeModelListing
} from '../../opencode/model-launch/opencode-model-catalog-listing'
import { openCodeModelConfigFiles } from '../../opencode/model-launch/opencode-model-config-files'
import { readOpenCodeConfigModelEfforts } from '../../opencode/model-launch/opencode-config-model-efforts'

import { agentSessionSetupFor } from '../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { loadGrokSkillRoots, loadOmpSkillRoots, loadOpenCodeSkillRoots } from './acp-skill-roots'
import {
  deliverGrokInstructions,
  deliverAppendSystemPromptInstructions,
  deliverOpenCodeInstructions
} from './acp-instructions'

import { GROK_SESSION_HISTORY } from '../../grok/grok-session-history'
import { resolveGrokHomeDir } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { GROK_TRANSCRIPT_IMPORT } from '../../grok/grok-transcript-import'
import { OPENCODE_SESSION_HISTORY } from '../../opencode/transcripts/opencode-session-history'
import { OPENCODE_TRANSCRIPT_IMPORT } from '../../opencode/transcripts/opencode-transcript-import'
import { assertOpenCodeCopyUsesLocalStore } from '../../../shared/agent-launch/startup/opencode-launch-command'
import { ompAgentDir, readOmpMcpServers } from '../../omp/omp-mcp-servers'
import { OMP_SESSION_HISTORY } from '../../omp/omp-session-history'
import { OMP_TRANSCRIPT_IMPORT } from '../../omp/omp-transcript-import'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { KIRO_LAUNCH_SPEC } from '../../kiro/kiro-acp-launch-spec'
import { GOOSE_LAUNCH_SPEC } from '../../goose/goose-acp-launch-spec'
import { AUGGIE_LAUNCH_SPEC } from '../../auggie/auggie-acp-launch-spec'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../../mimo/mimo-acp-launch-spec'
import { GEMINI_LAUNCH_SPEC } from '../../gemini/gemini-acp-launch-spec'
import { DROID_LAUNCH_SPEC } from '../../droid/droid-acp-launch-spec'
import { QWEN_CODE_LAUNCH_SPEC } from '../../qwen-code/qwen-code-acp-launch-spec'
import { CLINE_LAUNCH_SPEC } from '../../cline/cline-acp-launch-spec'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import { CODEBUDDY_LAUNCH_SPEC } from '../../codebuddy/codebuddy-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { QODER_CN_LAUNCH_SPEC } from '../../qoder-cn/qoder-cn-acp-launch-spec'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { OPENCODE_MINIMUM_VERSIONS, OPENCODE2_MINIMUM_VERSIONS } from './acp-minimum-versions'

const GROK_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'grok',
  command: 'grok',
  args: ({ fullAccess, pluginDirs }) => [
    'agent',
    ...(fullAccess ? ['--always-approve'] : []),
    ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    'stdio'
  ],
  env: {},
  dialect: GROK_ACP_DIALECT,
  historyCatchUp: 'prompt-id',
  loginCommand: agentSessionSetupFor('grok')?.loginCommand ?? [],
  // Prefer the launch environment's API key, then cached sign-in; never prompt interactively.
  authMethod: ({ advertised, env }) =>
    env.XAI_API_KEY?.trim() && advertised.includes('xai.api_key')
      ? 'xai.api_key'
      : advertised.includes('cached_token')
        ? 'cached_token'
        : undefined,
  account: directoryAccountBinding('GROK_HOME', (homePath) => join(homePath, '.grok')),
  installDirectories: ({ env }) => (env.GROK_HOME ? [join(env.GROK_HOME, 'bin')] : []),
  // initialize's currentModelId is the user-level default every new session opens on.
  modelDiscovery: {
    kind: 'initialize',
    read: readGrokModelCatalog,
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
    // No bypass flag; full access approves permission requests individually.
    args: () => ['acp'],
    // 1.x cannot answer ACP questions; 2.x ignores this guard and negotiates form support.
    env: { OPENCODE_CLIENT: 'acp', OPENCODE_ENABLE_QUESTION_TOOL: 'false' },
    scrubEnvironment: (env, inherited) => scrubOpenCodeAcpEnvironment(env, inherited),
    dialect: OPENCODE_REACTIVE_ACP_DIALECT,
    historyCatchUp: 'user-message-id',
    loginCommand: agentSessionSetupFor(row.agent)?.loginCommand ?? [],
    account: openCodeAcpAccountBinding(),
    launchAccount: {
      atLaunch: async () => {
        const state = await getManagedDataAccountService().ensureSharedOpenCodeReady()
        return activeSharedOpenCodeAccountId(state) ?? ''
      },
      current: () => cachedActiveSharedOpenCodeAccountId(),
      target: () => cachedActiveSharedOpenCodeAccountId(),
      usedBy: (launch) =>
        'accountHome' in launch && isSharedOpenCodeAccountHome(launch.accountHome as never),
      launchedId: (launch, key) =>
        'accountHome' in launch && isSharedOpenCodeAccountHome(launch.accountHome as never) && key
          ? key
          : undefined,
      spawned: (proc, chat) => {
        if (chat.key) {
          proc.onExit(claimOpenCodeProfileProcess(chat.key, 'shared'))
          return
        }
        const env = (proc as { spec?: { env?: Readonly<Record<string, string>> } }).spec?.env
        if (env?.XDG_DATA_HOME) {
          try {
            const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
            const legacyId = profileOfDataHome('opencode', env.XDG_DATA_HOME, root)
            if (legacyId) {
              proc.onExit(claimOpenCodeProfileProcess(legacyId, 'legacy'))
            }
          } catch {
            // Ignore outside app environment.
          }
        }
      }
    },
    onAuthObserved: (signedIn, launch) => {
      const prepared =
        'preparedAccount' in launch
          ? (launch as { preparedAccount?: { key?: string } }).preparedAccount
          : undefined
      noteOpenCodeAuthObserved(row.agent, launch.env, signedIn, prepared?.key)
    },
    installDirectories: ({ homePath }) => [join(homePath, '.opencode', 'bin')],
    modelConfigFiles: openCodeModelConfigFiles,
    modelConfigEfforts: readOpenCodeConfigModelEfforts,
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
    parse: parseOpenCodeModelListing,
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
  account: directoryAccountBinding('PI_CODING_AGENT_DIR', (homePath) =>
    join(homePath, '.omp', 'agent')
  ),
  installDirectories: () => [],
  // First release verified to serve ACP.
  minimumVersions: ['17.0.5'],
  // CLI listings include disabled models; use a disposable session (OMP cannot delete sessions).
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    argsInSessionFolder: (folder, args) => [...args, '--session-dir', folder]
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
  return ACP_LAUNCH_SPECS.find((spec) => spec.agent === agent) ?? null
}

/** True when the CLI meets the agent's launch floor and failed only Auto's higher version gate. */
export function acpAutoVersionFallbackAllowed(
  agent: string,
  installed: string,
  minimum: string
): boolean {
  const spec = acpLaunchSpecFor(agent)
  const autoMinimum = spec?.permissionModeConfig?.minimumVersion
  if (!autoMinimum || minimum !== autoMinimum) {
    return false
  }
  const launchMinimum = agentCliMinimumVersion(installed, spec.minimumVersions ?? [])
  return launchMinimum === null || compareAppVersions(installed, launchMinimum) >= 0
}
