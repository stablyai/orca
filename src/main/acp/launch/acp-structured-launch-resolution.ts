import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/antigravity-chat-auth-environment'
import { checkAcpLaunchVersion } from './acp-launch-version'
import type { McpServer } from '../generated/acp-protocol.generated'
import { botToolsOffInstruction } from '../../bots/bot-launch-tools'
import { withSessionMcpToolsEnv } from '../../mcp-servers/session-mcp-tools'
import { deliverHostMcpServersBesideConfig } from '../../mcp-servers/session-host-mcp-delivery'
import { acpLaunchServers } from '../../bots/bot-tools-acp'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'

import {
  assertStructuredAgentResolutionCurrent,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
// Launch from durable record values for the working directory, pinned account and resume session.

import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { AcpLaunchSpec, AcpPreparedAccount } from './acp-launch-contract'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { homeBeforeFirstTurn } from './acp-launch-home-before-first-turn'
import {
  nothingExchangedOn,
  type SavedProviderTurnReads
} from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import {
  childEnvironmentView,
  loadAcpSkillRoots,
  type AcpLaunchVisualsDeps
} from './acp-structured-launch-skill-roots'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { noteManagedServerUse } from '../../node-runtime/managed-runtime-release'
import type { AcpInstructionsLaunch } from './acp-instructions'
import { acpInstructionsWithVisuals, visualsByInstructions } from './acp-visuals-instructions'
import { withAcpToolFreeFolder } from '../session/acp-tool-free-run'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(
  launch: Pick<AcpStructuredLaunch, 'spec' | 'env' | 'envToDelete'>
): { env: Record<string, string>; envToDelete: string[] } {
  return launch.spec.sharedToolProcess
    ? withoutCallerIdentity(launch.env, launch.envToDelete)
    : { env: launch.env, envToDelete: launch.envToDelete }
}

export type AcpStructuredLaunch = StructuredAgentCommand & {
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
  args: string[]
  cwd: string
  /** Sealed for spawns; recovery reads use the unsealed agent environment. */
  env: Record<string, string>
  envToDelete: string[]
  fullAccess: boolean
  /** A tool-free run (`StructuredAgentLaunchBasis.toolFree`) and the empty folder it starts in. */
  toolFree?: { cwd: string }
  /** See `AcpInstructionsLaunch`. */
  sessionMeta?: Record<string, unknown>
  takesSessionMeta?: AcpInstructionsLaunch['takesSessionMeta']
  sessionMetaOptional?: true
  aroundSessionOpen?: AcpInstructionsLaunch['aroundSessionOpen']
  release?: AcpInstructionsLaunch['release']
  /** The bot's own tools and `spec.ownMcpServers`, opened with each session; absent: none. */
  mcpServers?: McpServer[]
  /** Carries grants that end with this app (a bot's tool-relay token), so it can't outlive it. */
  appBoundGrants?: true
  /** `mcpServerSetKey` of the servers Orca delivered, not the agent's own (its config's). */
  toolsKey?: string
  /** The saved model the launch line carries. */
  launchModel?: string
  /** Set by the account's preparation (`prepareAcpLaunch`). */
  preparedAccount?: AcpPreparedAccount
  /** A reattached kept agent's saved account, from its spawn's note (null: a login no saved account
   *  names): this launch's preparation says nothing of the login that agent runs on. */
  keptAccount?: string | null
  /** The launched program's version, when its check or managed release names it. */
  version?: string
  /** The home this launch moved the chat to, which the chat keeps from now on. */
  launchedAccountHome?: AgentSessionAccountHome
  resume: {
    sessionId: string
    key: string
    cursor?: string
    /** A chat-created session with no exchanged turn may never have been saved. */
    mayBeUnsaved: () => Promise<boolean>
    /** The writer decides which lost conversations still need warning rows. */
    lossKeys: readonly { key: string; reason: string }[]
  } | null
}

export type AcpStructuredLaunchPartDeps = {
  savedSession: SavedProviderTurnReads
  resolveCommand?: typeof resolveCliCommand
  homePath?: string
  inheritedEnv?: NodeJS.ProcessEnv
  probeVersion?: AgentCliVersionReader
  dataDirectory: string
} & Pick<AcpLaunchVisualsDeps, 'logger'>

export type AcpLaunchSettings = StructuredAgentCommandSettings &
  Partial<Pick<GlobalSettings, 'antigravityChatAuth'>>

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
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** What a launch runs, and the spec of the backend the account home pins. */
export type AcpLaunchInvocation = StructuredAgentCommand & {
  /** The managed release's version, when the launch runs one. */
  version?: string
  env: Record<string, string>
  envToDelete: string[]
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
}

/** Resolve chats and probes consistently; optionally refresh once after a missing-program lookup. */
export function resolveAcpLaunchInvocation(
  spec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readAcpLaunchInvocation(spec, accountHome, deps),
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory },
    deps.operation
  )
}

async function readAcpLaunchInvocation(
  agentSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  const baseSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const env: Record<string, string> = baseSpec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, deps.resolveLaunchEnv?.(baseSpec.agent), process.platform)
  )
  const commandSettings = deps.resolveCommandSettings?.()
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const envToDelete = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  if (auth) {
    Object.assign(env, await antigravityChatAuthEnvironment(auth, env))
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  Object.assign(env, spec.env)
  const invocation = resolveAcpLaunchCommand(spec, env, { ...deps, commandSettings })
  return { ...invocation, env, envToDelete, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}

export function acpStructuredLaunchPart(
  agentSpec: AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return withAcpToolFreeFolder(deps, async (basis, identity) => {
    const { record } = basis
    const movedHome = await homeBeforeFirstTurn(agentSpec, record, basis, deps.dataDirectory)
    const accountHome = movedHome ?? record.accountHome
    const { env, envToDelete, command, prefixArgs, spec, antigravityChatAuth, version } =
      await resolveAcpLaunchInvocation(agentSpec, accountHome, {
        resolveEnvironment: basis.baseEnvironment,
        resolveLaunchEnv: () => basis.launchEnv(),
        resolveCommandSettings: basis.commandSettings,
        refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
        resolveWorkingDirectory: basis.launchDirectory,
        ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
        ...(deps.homePath ? { homePath: deps.homePath } : {}),
        ...(deps.inheritedEnv ? { inheritedEnv: deps.inheritedEnv } : {}),
        dataDirectory: deps.dataDirectory
      })
    noteManagedServerUse(spec.agent, spec.managedRuntime, version)
    const cwd = await basis.launchDirectory()
    const visuals = spec.skillRoots || visualsByInstructions(spec) ? await basis.visuals() : null
    const linked = await basis.linkedSkills()
    // Only a folder with skills: these agents read it once, so a later link reaches them as a list.
    const linkedRoot = linked.projects.length > 0 ? linked.root : null
    const roots = [...(visuals ? [visuals.skill] : []), ...(linkedRoot ? [linkedRoot] : [])]
    // PATH may have changed since chat creation.
    const launchVersion = await checkAcpLaunchVersion(
      spec,
      { command, prefixArgs, cwd, env, chat: identity.sessionId },
      roots.length > 0,
      deps.probeVersion
    )
    if (launchVersion.status === 'tooOld') {
      throw AgentCliInstallationError.tooOld(spec.agent, launchVersion)
    }
    const inherited = deps.inheritedEnv ?? process.env
    const skill = await loadAcpSkillRoots(spec, deps, {
      sessionId: identity.sessionId,
      roots,
      visualsRoot: visuals?.skill ?? null,
      version: launchVersion.version,
      env,
      envToDelete,
      inherited
    })
    const loaded = skill?.loaded ?? []
    const skillLoaded = visuals && loaded.includes(visuals.skill) ? visuals : null
    // A managed release's receipt names its version; other programs answer the check.
    const launchedVersion = version ?? launchVersion.version
    // The agent's own servers, which a same-named server from the host's list leaves running. Like
    // its other tools, a read-only session gets none.
    const ownServers = basis.readOnly
      ? []
      : ((await spec.ownMcpServers?.({
          cwd,
          env: childEnvironmentView(env, inherited, envToDelete),
          version: launchedVersion
        })) ?? [])
    // An agent that ignores a session's servers gets none of the host list's; a bot's own are noted off.
    const also = ownServers.map((one) => one.name)
    const named = { env, cwd, also, hostOff: !!spec.botToolsOff, relays: acpSpecRelays(spec) }
    const tools = await deliverHostMcpServersBesideConfig(basis, spec.agent, named)
    // Why a bot's tools are off for this agent; its chat starts without them and is told so.
    const toolsOff = tools.servers.length > 0 ? spec.botToolsOff : undefined
    const unloaded = linkedRoot && loaded.includes(linkedRoot) ? [] : linked.projects
    const own = await basis.instructions(linkedSkillsSection(linked.projects, unloaded))
    const delivered = await acpInstructionsWithVisuals(
      spec,
      deps,
      {
        sessionId: identity.sessionId,
        text: toolsOff ? [own, botToolsOffInstruction(toolsOff)].filter(Boolean).join('\n\n') : own,
        env: childEnvironmentView({ ...env, ...skill?.env }, inherited, envToDelete),
        cwd,
        version: launchVersion.version
      },
      visuals && !skillLoaded ? visuals.skill : null
    )
    const instructions = delivered.launch
    const visualsLoaded = skillLoaded ?? (delivered.visuals ? visuals : null)
    const fullAccess = basis.permissionMode === 'full-access'
    // The host list's never shares a name with the agent's own (above).
    // A loader that needs the agent's version reads nothing without it (a kept agent's launch).
    const ownRead = !spec.ownMcpServers || (launchedVersion ?? null) !== null
    const { mcpServers, toolsKey } = await acpLaunchServers(tools, ownServers, toolsOff, ownRead)
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    // A load restores the conversation's own model, and a stale role there would stop the agent
    // before it opens; resumed chats apply their model through the session instead.
    const model = spec.launchesWithModel && !head ? record.options?.model : undefined
    const args = [
      ...spec.args({ fullAccess, pluginDirs: skill?.pluginDirs ?? [], model }),
      ...(skill?.args ?? []),
      ...(instructions?.args ?? [])
    ]
    return {
      launch: {
        spec,
        ...(antigravityChatAuth ? { antigravityChatAuth } : {}),
        command,
        prefixArgs,
        args: [...prefixArgs, ...args],
        fullAccess,
        ...(instructions?.sessionMeta
          ? {
              sessionMeta: instructions.sessionMeta,
              takesSessionMeta: instructions.takesSessionMeta,
              ...(instructions.sessionMetaOptional ? { sessionMetaOptional: true as const } : {})
            }
          : {}),
        ...(instructions?.aroundSessionOpen
          ? { aroundSessionOpen: instructions.aroundSessionOpen }
          : {}),
        ...(instructions?.release ? { release: instructions.release } : {}),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(toolsKey ? { toolsKey } : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(tools.appBound ? { appBoundGrants: true as const } : {}),
        ...(model ? { launchModel: model } : {}),
        ...(launchedVersion ? { version: launchedVersion } : {}),
        ...(movedHome ? { launchedAccountHome: movedHome } : {}),
        resume: head
          ? {
              sessionId: head.handle.nativeId,
              key: agentSessionProviderHandleKey(head.handle),
              cursor: head.handle.resumeCursor,
              mayBeUnsaved: async () =>
                head.origin === 'created' &&
                (await nothingExchangedOn(
                  deps.savedSession,
                  identity.sessionId,
                  head.handle.nativeId
                )),
              lossKeys: record.providerHandleChain.flatMap(({ replaces }) =>
                replaces &&
                (replaces.reason === 'restore-failed' ||
                  replaces.reason === 'backend-changed' ||
                  replaces.reason === 'poisoned')
                  ? [replaces]
                  : []
              )
            }
          : null
      },
      env: withNativeChatVisualsEnv(
        withSessionMcpToolsEnv({ ...env, ...skill?.env, ...instructions?.env }, tools),
        visualsLoaded
      ),
      inheritedEnvToDelete: [
        ...envToDelete,
        // An inherited scratch directory belongs to a different chat.
        ...(visualsLoaded ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ]
    }
  })
}
