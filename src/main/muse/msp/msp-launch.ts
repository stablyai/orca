// Launch resolution, binary discovery, environment prep, and SessionConfig assembly for `muse serve` (MSP).

import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { BotToolServer } from '#shared/bot-tools'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { requireLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { restoreManagedDataAccountEnvironment } from '#shared/agent-launch/environment/managed-data-account-environment'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { museManagedAccountEnvForDataDir } from '../muse-managed-account-env'
import { expandLeadingHomePath, resolveHomeDirOverride } from '../../filesystem/home-path-expansion'
import { resolveMuseInstall } from '../../rate-limits/providers/muse/muse-install-layout'
import {
  resolveAgainAfterRefreshOnMissingProgram,
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  checkAgentCliVersion,
  type AgentCliVersionCheck,
  type AgentCliVersionReader
} from '../../agent-launch/preflight/agent-cli-version-probe'
import {
  nativeChatVisualsSection,
  withNativeChatVisualsEnv,
  type PrepareNativeChatVisuals
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { withSessionMcpToolsEnv, type SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../pty/environment/windows-app-path'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isWindowsProcessStartTimeAvailable } from '../../windows/windows-process-table'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  nothingExchangedOn,
  type SavedProviderTurnReads
} from '../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import type { LinkedSkills } from '../../native-chat/native-chat-skill-roots'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { MspApprovalMode, MspSessionConfig, MspSessionMcpServerConfig } from './msp-protocol'

/** Minimum Muse CLI version for native MSP (`muse serve`) chats and bots. */
export const MUSE_MSP_MINIMUM_VERSIONS = ['1.4.25'] as const

export const MUSE_MSP_BASE_ENV: Readonly<Record<string, string>> = {
  MUSE_NO_AUTO_UPDATE: '1',
  MUSE_LOGIN: '0',
  MUSE_LAUNCHER_INSTALL: '0'
}

export type MuseMspResolvedLaunch = {
  command: string
  prefixArgs: readonly string[]
  args: readonly string[]
  cwd: string
  env: Record<string, string>
  envToDelete: string[]
  commandEnv?: Record<string, string>
  accountDir: string
  previous: AgentSessionProviderHandleLink | null
  lossKeys?: readonly NonNullable<AgentSessionProviderHandleLink['replaces']>[]
  mayBeUnsaved?: () => Promise<boolean>
  resumeSessionId: string | null
  resumeCursor: string | null
  permissionMode: AgentChatPermissionChoice
  approvalMode: MspApprovalMode | undefined
  disableApprovalJudge: boolean
  developerPrompt: string | null
  mcpServers: Record<string, MspSessionMcpServerConfig>
  orcaMcpServerNames: readonly string[]
  readOnly: boolean
  toolFree: boolean
}

export const MUSE_LOSS_WARNING_KINDS = {
  'restore-failed': 'sessionNotRestored',
  'restore-failed-catch-up': 'sessionRestoredWithHistory',
  'mcp-servers-changed': 'sessionReplacedForMcpServers',
  'backend-changed': 'sessionBackendChanged',
  poisoned: 'sessionRestoredWithHistory'
} as const

export type MuseLossWarningReason = keyof typeof MUSE_LOSS_WARNING_KINDS

export function isMuseLossWarningReason(
  reason: string | undefined
): reason is MuseLossWarningReason {
  return reason !== undefined && Object.hasOwn(MUSE_LOSS_WARNING_KINDS, reason)
}

export function resolveMuseAccountDir(
  launchEnv: Readonly<Record<string, string | undefined>>
): string {
  const tildeHome = resolveAbsoluteDirOverride(
    readEnvironmentVariable(launchEnv, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
    homedir()
  )
  const saved = readEnvironmentVariable(launchEnv, 'XDG_DATA_HOME')?.trim()
  const path =
    saved === undefined
      ? resolveHomeDirOverride(process.env.XDG_DATA_HOME, tildeHome)
      : expandLeadingHomePath(saved, tildeHome)
  return path || join(tildeHome, '.local', 'share')
}

export function museApprovalModeForPermission(
  mode: AgentChatPermissionChoice
): MspApprovalMode | undefined {
  switch (mode) {
    case 'ask':
      return 'onRequest'
    case 'auto':
      return 'promptUnmatched'
    case 'full-access':
      return 'allowAll'
    case 'accept-edits':
      return 'promptUnmatched'
    case 'own':
      return undefined
  }
}

export function musePermissionForApprovalMode(
  mode: string | undefined,
  disableApprovalJudge: boolean
): AgentChatPermissionChoice | undefined {
  switch (mode) {
    case 'allowAll':
      return 'full-access'
    case 'onRequest':
      return 'ask'
    case 'promptUnmatched':
      return disableApprovalJudge ? 'ask' : 'auto'
    case 'denyUnmatched':
      return 'ask'
    case undefined:
    default:
      return undefined
  }
}

export async function resolveMuseMspCommandAsync(
  env: Readonly<Record<string, string | undefined>>,
  commandSettings: StructuredAgentCommandSettings = {}
): Promise<StructuredAgentCommand> {
  const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
  const basePathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null
  const localBin = join(homePath, '.local', 'bin')
  const pathEnv = basePathEnv ? `${localBin}${delimiter}${basePathEnv}` : localBin
  const resolved = await resolveStructuredAgentCommandAsync('muse', commandSettings, {
    pathEnv,
    homePath
  })
  // Bypass the launcher wrapper when a versioned binary is present so auto-update/login never write to stdout.
  if (resolved.command && resolved.prefixArgs.length === 0) {
    const install = await resolveMuseInstall(resolved.command).catch(() => null)
    if (install?.kind === 'versioned' && install.program) {
      return { ...resolved, command: install.program }
    }
  }
  return resolved
}

export function checkMuseMspVersion(
  launch: {
    command: string
    prefixArgs?: readonly string[]
    cwd: string
    env: Record<string, string>
  },
  read?: AgentCliVersionReader
): Promise<AgentCliVersionCheck> {
  return checkAgentCliVersion(
    {
      program: launch.command,
      prefixArgs: launch.prefixArgs,
      cwd: launch.cwd,
      env: launch.env
    },
    MUSE_MSP_MINIMUM_VERSIONS,
    read
  )
}

export async function resolveMuseMspInvocation(deps: {
  accountDir: string
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  commandSettings?: StructuredAgentCommandSettings
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveWorkingDirectory?: () => Promise<string> | string
}): Promise<StructuredAgentCommand & { env: Record<string, string> }> {
  return resolveAgainAfterRefreshOnMissingProgram(
    async () => {
      const sourceEnv = await deps.resolveEnvironment()
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(sourceEnv)) {
        if (value !== undefined) {
          env[key] = value
        }
      }
      restoreManagedDataAccountEnvironment(env)
      inheritWindowsDiscoveryPath(sourceEnv, env)
      Object.assign(env, MUSE_MSP_BASE_ENV, museManagedAccountEnvForDataDir(deps.accountDir))
      env.XDG_DATA_HOME = deps.accountDir
      const command = await resolveMuseMspCommandAsync(env, deps.commandSettings)
      const mergedEnv = command.envOverrides
        ? overlayEnvironmentVariables(env, command.envOverrides, process.platform)
        : env
      if (command.envOverrides) {
        Object.assign(
          mergedEnv,
          MUSE_MSP_BASE_ENV,
          museManagedAccountEnvForDataDir(deps.accountDir)
        )
        mergedEnv.XDG_DATA_HOME = deps.accountDir
        inheritWindowsDiscoveryPath(sourceEnv, mergedEnv)
      }
      return { ...command, env: mergedEnv }
    },
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory }
  )
}

function toMspMcpServerConfig(server: BotToolServer): MspSessionMcpServerConfig {
  if ('url' in server) {
    return {
      transport: 'streamableHttp',
      url: server.url,
      ...(server.headers && Object.keys(server.headers).length > 0
        ? { headers: { ...server.headers } }
        : {}),
      mode: 'optional'
    }
  }
  return {
    transport: 'stdio',
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: [...server.args] } : {}),
    ...(server.env && Object.keys(server.env).length > 0 ? { env: { ...server.env } } : {}),
    mode: 'optional'
  }
}

export function buildMuseSessionMcpServers(tools: SessionMcpTools): {
  mcpServers: Record<string, MspSessionMcpServerConfig>
  names: string[]
} {
  const mcpServers: Record<string, MspSessionMcpServerConfig> = {}
  const names: string[] = []
  for (const server of tools.servers) {
    mcpServers[server.name] = toMspMcpServerConfig(server)
    names.push(server.name)
  }
  return { mcpServers, names }
}

export function buildMuseSessionConfig(
  launch: Pick<MuseMspResolvedLaunch, 'developerPrompt' | 'mcpServers'>,
  grantedCapabilities: ReadonlySet<string>
): MspSessionConfig | undefined {
  const config: MspSessionConfig = {}
  const trimmedPrompt = launch.developerPrompt?.trim()
  if (trimmedPrompt) {
    config.developerPrompt = trimmedPrompt
  }
  if (Object.keys(launch.mcpServers).length > 0 && grantedCapabilities.has('sessionMcp')) {
    config.mcpServers = launch.mcpServers
  }
  return Object.keys(config).length > 0 ? config : undefined
}

export function museProcessLaunchFromResolved(
  launch: Pick<
    MuseMspResolvedLaunch,
    'command' | 'prefixArgs' | 'args' | 'cwd' | 'env' | 'envToDelete'
  >
): ProviderProcessLaunch {
  return {
    command: launch.command,
    args: [...launch.prefixArgs, ...launch.args],
    cwd: launch.cwd,
    env: launch.env,
    envToDelete: launch.envToDelete
  }
}

export type MuseMspLaunchPartDeps = {
  probeVersion?: AgentCliVersionReader
  savedSession?: SavedProviderTurnReads
}

export type MuseMspLaunchBasis = {
  record: AgentSessionRecord
  launchDirectory(): Promise<string>
  environment(): Promise<Record<string, string>>
  commandSettings(): StructuredAgentCommandSettings
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  permissionMode?: AgentChatPermissionChoice
  visuals(): Promise<Awaited<ReturnType<PrepareNativeChatVisuals>>>
  linkedSkills(): Promise<LinkedSkills>
  instructions(linkedSkills: string | null): Promise<string | null>
  toolServers(relays: boolean): Promise<SessionMcpTools>
  readOnly: unknown
  toolFree: boolean
}

export function museMspLaunchPart(deps: MuseMspLaunchPartDeps = {}) {
  return async (
    basis: MuseMspLaunchBasis
  ): Promise<{
    env: Record<string, string>
    inheritedEnvToDelete: string[]
    commandEnv?: Record<string, string>
    launch: Omit<MuseMspResolvedLaunch, 'cwd' | 'env' | 'envToDelete'>
  }> => {
    const { record } = basis
    if (process.platform === 'win32' && !isWindowsProcessStartTimeAvailable()) {
      throw new Error('Muse structured sessions require Windows process creation-time proof')
    }
    const accountHome = requireLegacyAgentSessionAccountHome(record.accountHome)
    const cwd = await basis.launchDirectory()
    const invocation = await resolveMuseMspInvocation({
      accountDir: accountHome.path,
      resolveEnvironment: () => basis.environment(),
      commandSettings: basis.commandSettings(),
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: () => cwd
    })
    const versionCheck = await checkMuseMspVersion(
      {
        command: invocation.command,
        prefixArgs: invocation.prefixArgs,
        cwd,
        env: invocation.env
      },
      deps.probeVersion
    )
    if (versionCheck.status === 'tooOld') {
      throw new Error(
        `Muse ${versionCheck.version} is too old for native chat (requires ${versionCheck.minimumVersion}+)`
      )
    }
    if (versionCheck.status === 'missing') {
      throw new Error(`Muse CLI was not found at ${invocation.command}`)
    }
    if (versionCheck.status === 'cwdAccessDenied') {
      throw new Error(`Muse could not access working directory ${cwd}`)
    }

    const permissionMode: AgentChatPermissionChoice = basis.permissionMode ?? 'ask'
    const approvalMode = museApprovalModeForPermission(permissionMode)
    // Disable Muse's internal LLM reviewer under Ask so every approval prompt reaches the person.
    const disableApprovalJudge = permissionMode === 'ask'
    const visuals = await basis.visuals()
    const linked = await basis.linkedSkills()
    const linkedSection =
      linked.projects.length > 0 ? linkedSkillsSection(linked, linked.projects) : null
    const baseInstructions = await basis.instructions(linkedSection)
    const visualsSection = visuals ? nativeChatVisualsSection(visuals.skill) : null
    const developerPrompt =
      [baseInstructions?.trim(), visualsSection?.trim()].filter(Boolean).join('\n\n') || null

    const tools = await basis.toolServers(false)
    const { mcpServers, names: orcaMcpServerNames } = buildMuseSessionMcpServers(tools)

    let env = withNativeChatVisualsEnv(invocation.env, visuals)
    env = withSessionMcpToolsEnv(env, tools)
    if (disableApprovalJudge) {
      env = { ...env, MUSE_DISABLE_APPROVAL_JUDGE: '1' }
    }

    const previous = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const lossKeys = record.providerHandleChain.flatMap(({ replaces }) =>
      replaces && isMuseLossWarningReason(replaces.reason) ? [replaces] : []
    )
    const { savedSession } = deps
    const mayBeUnsaved =
      previous && savedSession
        ? () =>
            previous.origin === 'created'
              ? nothingExchangedOn(
                  savedSession,
                  record.sessionId,
                  previous.handle.nativeId,
                  previous.mintedAtFence
                )
              : Promise.resolve(false)
        : undefined
    const args = ['serve']
    if (basis.readOnly) {
      args.push('--disable-write', '--disable-shell')
    }

    return {
      env,
      inheritedEnvToDelete: disableApprovalJudge ? [] : ['MUSE_DISABLE_APPROVAL_JUDGE'],
      ...(Object.keys(tools.commandEnv).length > 0 ? { commandEnv: tools.commandEnv } : {}),
      launch: {
        command: invocation.command,
        prefixArgs: invocation.prefixArgs,
        args,
        accountDir: accountHome.path,
        previous,
        ...(lossKeys.length > 0 ? { lossKeys } : {}),
        ...(mayBeUnsaved ? { mayBeUnsaved } : {}),
        resumeSessionId: previous?.handle.nativeId ?? null,
        // Never send a legacy `acp` cursor to `muse serve` as an MSP viewCursor.
        resumeCursor:
          previous?.handle.transport === 'muse-msp' ? (previous.handle.resumeCursor ?? null) : null,
        permissionMode,
        approvalMode,
        disableApprovalJudge,
        developerPrompt,
        mcpServers,
        orcaMcpServerNames,
        readOnly: basis.readOnly !== null,
        toolFree: basis.toolFree
      }
    }
  }
}
