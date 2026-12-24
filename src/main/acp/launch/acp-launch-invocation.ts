// What a chat's or probe's launch runs, and what resolving it reads.
import { isAgentFullAccessBlocked } from '../../../shared/agent-launch/permissions/agent-full-access-policy'
import type {
  StructuredAgentCommand,
  StructuredAgentCommandSettings,
  StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { DSH_GATEWAY_KEY_ENV, dshGatewayInheritsShellKey } from '#shared/settings/dsh-local-gateway'
import { cachedLoginShellVariable } from '../../startup/shell-environment/login-shell-environment-cache'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { McpServer } from '../generated/acp-protocol.generated'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import type { SavedProviderTurnReads } from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import type { AcpLaunchVisualsDeps } from './acp-structured-launch-skill-roots'
import type { AcpVisualsLaunchFields } from './acp-visuals-instructions'
import type * as contract from './acp-launch-contract'
import {
  OPENCODE_BACKGROUND_COMPACTION_MIN_VERSION,
  withOpenCodeBackgroundCompactionDisabled
} from '../../opencode/opencode-inline-config'
import { hasReachedAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import {
  overlayLaunchEnvironment,
  readEnvironmentVariable
} from '../../../shared/shell/launch/environment-overlay'
import { childEnvironmentView } from './acp-structured-launch-skill-roots'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'

export type AcpStructuredLaunch = StructuredAgentCommand &
  AcpVisualsLaunchFields &
  contract.AcpSessionStoreLaunchFields & {
    spec: contract.AcpLaunchSpec
    antigravityChatAuth?: AntigravityChatAuthConfig
    args: string[]
    cwd: string
    /** Sealed for spawns; recovery reads use the unsealed agent environment. */
    env: Record<string, string>
    envToDelete: string[]
    defaultEnv?: Readonly<Record<string, string>>
    authSnapshot?: Promise<string>
    isSettingsCurrent?: () => boolean
    fullAccess: boolean
    /** False for read-only/tool-free launches that must not inherit host user overrides. */
    allowUserOverrides?: boolean
    /** A tool-free run (`StructuredAgentLaunchBasis.toolFree`) and the empty folder it starts in. */
    toolFree?: { cwd: string }
    /** The bot's own tools and `spec.ownMcpServers`, opened with each session; absent: none. */
    mcpServers?: McpServer[]
    /** Names of Orca-delivered servers in `mcpServers` (excluding `spec.ownMcpServers`). */
    orcaMcpServerNames?: readonly string[]
    /** Whether this launch runs in a bot home (tracks Antigravity MCP scope even when empty). */
    botScopedMcp?: true
    /** True only when the non-bot host MCP config file and `.orca` directory are absent (`ENOENT`). */
    hostMcpConfigAbsent?: true
    /** Carries grants that end with this app (a bot's tool-relay token), so it can't outlive it. */
    appBoundGrants?: true
    /** `mcpServerSetKey` of the servers Orca delivered, not the agent's own (its config's). */
    toolsKey?: string
    /** The saved model the launch line carries. */
    launchModel?: string
    /** The chat's saved model and effort picks, carried for replacement restoration. */
    intendedOptions?: { model?: string; effort?: string }
    /** See `AcpLaunchInvocation.kept`; `only` also when the login couldn't be prepared for it. */
    kept?: contract.AcpKeptLaunch
    /** Set by the account's preparation (`prepareAcpLaunch`). */
    preparedAccount?: contract.AcpPreparedAccount
    /** The launched program's version, when its check or managed release names it. */
    version?: string
    /** OpenCode 2.3.1+ background compaction state applied at launch, when controllable. */
    backgroundCompactionApplied?: boolean
    /** The home this launch runs on (moved home before first turn, else the record's home). */
    accountHome?: AgentSessionAccountHome
    /** The home this launch moved the chat to, which the chat keeps from now on. */
    launchedAccountHome?: AgentSessionAccountHome
    resume: {
      sessionId: string
      key: string
      cursor?: string
      /** Adopted handle, including later resumes when the dialect needs its original policy. */
      adopted?: true
      /** True when the chat journal durably recorded this provider session as poisoned. */
      poisoned?: boolean
      /** A chat-created session with no exchanged turn may never have been saved. */
      mayBeUnsaved: () => Promise<boolean>
      /** The writer decides which lost conversations still need warning rows. */
      lossKeys: readonly { key: string; reason: string }[]
    } | null
  }

export type AcpStructuredLaunchPartDeps = {
  savedSession: SavedProviderTurnReads
  resolveCommand?: typeof resolveCliCommand
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  homePath?: string
  inheritedEnv?: NodeJS.ProcessEnv
  probeVersion?: AgentCliVersionReader
  dataDirectory: string
  /** This host's opt-in to background compaction; when provided and false, disables OpenCode 2.x's default. */
  backgroundCompaction?: () => boolean
} & Pick<AcpLaunchVisualsDeps, 'logger'>

export type AcpLaunchSettings = StructuredAgentCommandSettings &
  Partial<
    Pick<
      GlobalSettings,
      | 'antigravityChatAuth'
      | 'nativeChatInheritShellEnvironment'
      | 'nativeChatShellEnvironmentVariables'
    >
  >

export type AcpLaunchInvocationDeps = {
  operation?: StructuredAgentResolutionOperation
  /** Reread per acquisition. */
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  /** Reread per acquisition; absent uses the stock command. */
  resolveCommandSettings?: () => AcpLaunchSettings
  /** Optional environment refresh after a missing-program lookup. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolves relative PATH entries against the launch directory. */
  resolveWorkingDirectory?: () => Promise<string> | string
  /** The chat launching: one whose agent the terminal host kept reattaches without its program. */
  chat?: string
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** What a launch runs, and the spec of the backend the account home pins. */
export type AcpLaunchInvocation = StructuredAgentCommand & {
  /** The managed release's version, when the launch runs one. */
  version?: string
  kept?: AcpKeptLaunch
  env: Record<string, string>
  envToDelete: string[]
  defaultEnv?: Readonly<Record<string, string>>
  authSnapshot?: Promise<string>
  isSettingsCurrent?: () => boolean
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
}

function acpLaunchSettingsKey(agent: string, settings: AcpLaunchSettings): string {
  const cmd = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  const agentEnv = settings.agentDefaultEnv?.[agent] ?? {}
  const env = Object.entries(agentEnv).sort(([a], [b]) => a.localeCompare(b))
  const gateway = agent === 'dsh' ? settings.dshLocalGateway : undefined
  const inheritsKey =
    gateway?.enabled &&
    readEnvironmentVariable(agentEnv, DSH_GATEWAY_KEY_ENV) === undefined &&
    dshGatewayInheritsShellKey(settings, process.platform)
  return JSON.stringify([cmd, env, gateway, inheritsKey])
}

function inheritedGatewayKey(settings: AcpLaunchSettings): string | undefined {
  if (
    !settings.dshLocalGateway?.enabled ||
    readEnvironmentVariable(settings.agentDefaultEnv?.dsh ?? {}, DSH_GATEWAY_KEY_ENV) !== undefined
  ) {
    return undefined
  }
  const shellKey = dshGatewayInheritsShellKey(settings, process.platform)
    ? cachedLoginShellVariable(DSH_GATEWAY_KEY_ENV)
    : undefined
  return shellKey ?? readEnvironmentVariable(process.env, DSH_GATEWAY_KEY_ENV)
}

export function acpLaunchSettingsCheck(
  agent: string,
  settings: AcpLaunchSettings,
  read: () => AcpLaunchSettings
): () => boolean {
  const settingsKey = acpLaunchSettingsKey(agent, settings)
  const gatewayKey = agent === 'dsh' ? inheritedGatewayKey(settings) : undefined
  return () => {
    const latest = read()
    return (
      acpLaunchSettingsKey(agent, latest) === settingsKey &&
      (agent !== 'dsh' || inheritedGatewayKey(latest) === gatewayKey)
    )
  }
}

/** Publishes an ACP auth observation only when the launch's command/env settings are still current. */
export function notifyAcpAuthObserved(
  spec: Pick<AcpLaunchSpec, 'onAuthObserved'>,
  signedIn: boolean,
  launch: Pick<
    AcpLaunchInvocation,
    | 'command'
    | 'prefixArgs'
    | 'env'
    | 'envToDelete'
    | 'defaultEnv'
    | 'antigravityChatAuth'
    | 'isSettingsCurrent'
  >,
  authSnapshot?: Promise<string>
): void {
  if (launch.isSettingsCurrent?.() !== false) {
    spec.onAuthObserved?.(signedIn, { ...launch, authSnapshot })
  }
}

/** The working directory a launch's process spawns in; see `AcpLaunchSpec.processCwd`. */
export async function acpProcessCwd(launch: {
  spec: Pick<AcpLaunchSpec, 'processCwd'>
  cwd: string
  env: Readonly<Record<string, string | undefined>>
}): Promise<string> {
  return (await launch.spec.processCwd?.({ cwd: launch.cwd, env: launch.env })) ?? launch.cwd
}

/** Resolves user launch overrides (filtered user args and fullAccess under `own`), gated off for read-only/tool-free runs. */
export async function resolveAcpLaunchUserOverrides(
  invocation: Pick<AcpLaunchInvocation, 'spec' | 'env' | 'kept'>,
  basis: Pick<StructuredAgentLaunchBasis, 'permissionMode' | 'readOnly' | 'toolFree'> & {
    record: Pick<StructuredAgentLaunchBasis['record'], 'launchArgs'>
  },
  resolveLaunchArgs?: () => Promise<string[]> | string[],
  cwd?: string
): Promise<{
  userArgs: string[]
  kept: AcpKeptLaunch | undefined
  fullAccess: boolean
  allowUserOverrides: boolean
}> {
  const { spec, env } = invocation
  const allowUserOverrides = !basis.readOnly && !basis.toolFree
  let { kept } = invocation
  let userArgs: string[] = []
  if (allowUserOverrides && kept !== 'only' && spec.userLaunchArgs) {
    try {
      const raw = resolveLaunchArgs ? await resolveLaunchArgs() : (basis.record.launchArgs ?? [])
      userArgs = spec.userLaunchArgs(raw, env, cwd)
    } catch (error) {
      if (!kept) {
        throw error
      }
      kept = 'only'
    }
  }
  const fullAccess =
    allowUserOverrides &&
    !isAgentFullAccessBlocked() &&
    (basis.permissionMode === 'full-access' ||
      (basis.permissionMode === 'own' &&
        (await spec.ownPermissionGrantsFullAccess?.(env)) === true))
  return { userArgs, kept, fullAccess, allowUserOverrides }
}

/** Recheck permissions and the prepared DSH route at the last synchronous spawn boundary. */
export function assertAcpLaunchAllowed(
  launch: Pick<AcpLaunchInvocation, 'spec' | 'isSettingsCurrent'> & { fullAccess?: boolean }
): void {
  if (launch.fullAccess && isAgentFullAccessBlocked()) {
    throw new Error('Your team turned off Full access. Send your message again to continue.')
  }
  if (launch.spec.agent === 'dsh' && launch.isSettingsCurrent?.() === false) {
    throw new Error('DeepSeek Harness settings changed before launch. Please try again.')
  }
}

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(launch: {
  spec: AcpLaunchSpec
  env: Record<string, string>
  envToDelete: string[]
}): { env: Record<string, string>; envToDelete: string[] } {
  if (!launch.spec.sharedToolProcess) {
    return { env: launch.env, envToDelete: launch.envToDelete }
  }
  const stripped = withoutCallerIdentity(launch.env, launch.envToDelete)
  // A shared tool process serves multiple chats, so per-chat scratch dirs travel per session, never in process env.
  const caseInsensitive = process.platform === 'win32'
  const scratchKeys = new Set([NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV])
  const isScratchKey = (key: string) => scratchKeys.has(caseInsensitive ? key.toUpperCase() : key)
  return {
    env: Object.fromEntries(Object.entries(stripped.env).filter(([key]) => !isScratchKey(key))),
    envToDelete: [
      ...new Set([
        ...stripped.envToDelete,
        NATIVE_CHAT_SCRATCH_DIR_ENV,
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ])
    ]
  }
}

export function withOpenCodeBackgroundCompactionEnv(
  launched: { env: Record<string, string>; envToDelete: string[] },
  input: {
    agent: string
    version: string | null
    backgroundCompaction?: () => boolean
    inherited: NodeJS.ProcessEnv
  }
): { env: Record<string, string>; envToDelete: string[]; backgroundCompactionApplied?: boolean } {
  if (
    (input.agent !== 'opencode' && input.agent !== 'opencode2') ||
    !input.backgroundCompaction ||
    input.version === null ||
    !hasReachedAppVersion(input.version, OPENCODE_BACKGROUND_COMPACTION_MIN_VERSION)
  ) {
    return launched
  }
  if (input.backgroundCompaction()) {
    return { ...launched, backgroundCompactionApplied: true }
  }
  const existingContent = readEnvironmentVariable(
    childEnvironmentView(launched.env, input.inherited, launched.envToDelete),
    'OPENCODE_CONFIG_CONTENT',
    process.platform
  )
  const config = withOpenCodeBackgroundCompactionDisabled(existingContent)
  return config
    ? {
        ...overlayLaunchEnvironment(launched, process.platform, {
          OPENCODE_CONFIG_CONTENT: config
        }),
        backgroundCompactionApplied: false
      }
    : launched
}
