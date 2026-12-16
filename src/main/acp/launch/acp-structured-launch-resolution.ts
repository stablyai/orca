import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/antigravity-chat-auth-environment'
import { resolveAcpVersionedSpec } from './acp-launch-version'
import type { McpServer } from '../generated/acp-protocol.generated'
import { botToolsOffInstruction } from '../../bots/bot-launch-tools'
import { withSessionMcpToolsEnv } from '../../mcp-servers/session-mcp-tools'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import * as launchMcp from './acp-structured-launch-mcp'
import {
  overlayEnvironmentVariables,
  overlayLaunchEnvironment
} from '../../../shared/shell/launch/environment-overlay'

import {
  assertStructuredAgentResolutionCurrent,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
// Launch from durable record values for the working directory, pinned account and resume session.

import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type * as contract from './acp-launch-contract'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import { homeBeforeFirstTurn } from './acp-launch-home-before-first-turn'
import type { SavedProviderTurnReads } from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import { resolveAcpLaunchResume } from '../session/start/acp-session-reopen-failure'
import * as skillRoots from './acp-structured-launch-skill-roots'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { noteManagedServerUse } from '../../node-runtime/managed-runtime-release'
import {
  acpInstructionsWithVisuals,
  acpVisualsLaunch,
  canLoadAcpVisuals,
  type AcpVisualsLaunchFields
} from './acp-visuals-instructions'
import { withAcpToolFreeFolder } from '../session/acp-tool-free-run'
export type { AcpToolFreeStore } from '../session/acp-tool-free-run'
export { acpProcessEnvironment } from './acp-launch-invocation'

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
    /** The home this launch runs on (moved home before first turn, else the record's home). */
    accountHome?: AgentSessionAccountHome
    /** The home this launch moved the chat to, which the chat keeps from now on. */
    launchedAccountHome?: AgentSessionAccountHome
    resume: {
      sessionId: string
      key: string
      cursor?: string
      /** True when the head provider handle was adopted from external history (`origin === 'adopted'`). */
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
} & Pick<skillRoots.AcpLaunchVisualsDeps, 'logger'>

export type {
  AcpLaunchInvocation,
  AcpLaunchInvocationDeps,
  AcpLaunchSettings
} from './acp-launch-invocation'
import {
  resolveAcpLaunchUserOverrides,
  type AcpLaunchInvocation,
  type AcpLaunchInvocationDeps
} from './acp-launch-invocation'

/** Resolve chats and probes consistently; optionally refresh once after a missing-program lookup. */
export function resolveAcpLaunchInvocation(
  spec: contract.AcpLaunchSpec,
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
  agentSpec: contract.AcpLaunchSpec,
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
  const scrubbed = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  const authEnv = auth ? await antigravityChatAuthEnvironment(auth, env) : undefined
  if (auth) {
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  const resolved = overlayLaunchEnvironment(
    { env, envToDelete: scrubbed },
    process.platform,
    authEnv,
    spec.env
  )
  const kept =
    deps.chat !== undefined &&
    acpSpecRelays(spec) &&
    keptRunningProviderRelayPid(deps.chat) !== null
  let invocation: StructuredAgentCommand & { version?: string; kept?: contract.AcpKeptLaunch }
  try {
    invocation = {
      ...resolveAcpLaunchCommand(spec, resolved.env, { ...deps, commandSettings }),
      ...(kept ? { kept: 'running' } : {})
    }
  } catch (error) {
    if (!kept) {
      throw error
    }
    invocation = { command: spec.command, prefixArgs: [], kept: 'only' }
  }
  return { ...invocation, ...resolved, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}

export function acpStructuredLaunchPart(
  agentSpec: contract.AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return withAcpToolFreeFolder(deps, async (basis, identity) => {
    // A custom agent's spec changes in place when its settings are saved; one launch reads one
    // version of the command, environment and arguments however long it awaits in between.
    // The copy is this launch's alone; the next launch copies the spec as it is then.
    const launchSpec = { ...agentSpec }
    const { record } = basis
    const movedHome = await homeBeforeFirstTurn(launchSpec, record, basis, deps.dataDirectory)
    const accountHome = movedHome ?? record.accountHome
    const invocation = await resolveAcpLaunchInvocation(launchSpec, accountHome, {
      chat: identity.sessionId,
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
    const { env, envToDelete, command, prefixArgs, spec, antigravityChatAuth, version } = invocation
    noteManagedServerUse(spec.agent, spec.managedRuntime, version)
    const cwd = await basis.launchDirectory()
    const visuals = canLoadAcpVisuals(spec, basis) ? await basis.visuals() : null
    const linked = await basis.linkedSkills()
    // Only a folder with skills: these agents read it once, so a later link reaches them as a list.
    const linkedRoot = linked.projects.length > 0 ? linked.root : null
    const roots = [...(visuals ? [visuals.skill] : []), ...(linkedRoot ? [linkedRoot] : [])]
    // PATH may have changed since chat creation; a kept-only reattach never runs the program.
    const versioned = await resolveAcpVersionedSpec(
      invocation,
      basis,
      { cwd, chat: identity.sessionId, wantVersion: roots.length > 0 },
      deps.probeVersion
    )
    const { probedVersion, launchedVersion, spec: effectiveSpec } = versioned
    const { userArgs, kept, fullAccess, allowUserOverrides } = await resolveAcpLaunchUserOverrides(
      invocation,
      basis,
      deps.resolveLaunchArgs,
      cwd
    )
    const inherited = deps.inheritedEnv ?? process.env
    const skill = await skillRoots.loadAcpSkillRoots(spec, deps, {
      sessionId: identity.sessionId,
      roots,
      visualsRoot: visuals?.skill ?? null,
      version: probedVersion,
      env,
      envToDelete,
      inherited
    })
    const loaded = skill?.loaded ?? []
    const skillLoaded = visuals && loaded.includes(visuals.skill) ? visuals : null
    const afterSkill = overlayLaunchEnvironment({ env, envToDelete }, process.platform, skill?.env)
    const mcp = await launchMcp.loadAcpLaunchMcpInputs(spec, basis, {
      cwd,
      env,
      envToDelete,
      inherited,
      launchedVersion
    })
    const { tools, toolsOff } = mcp
    const unloaded = linkedRoot && loaded.includes(linkedRoot) ? [] : linked.projects
    const own = await basis.instructions(linkedSkillsSection(linked.projects, unloaded))
    const delivered = await acpInstructionsWithVisuals(
      spec,
      deps,
      {
        sessionId: identity.sessionId,
        text: toolsOff ? [own, botToolsOffInstruction(toolsOff)].filter(Boolean).join('\n\n') : own,
        env: skillRoots.childEnvironmentView(afterSkill.env, inherited, afterSkill.envToDelete),
        cwd,
        version: probedVersion
      },
      visuals && !skillLoaded ? visuals : null
    )
    const instructions = delivered.launch
    const visualsLoaded =
      skillLoaded ?? (delivered.visuals || spec.sharedToolProcess?.deliverVisuals ? visuals : null)
    const launched = overlayLaunchEnvironment(afterSkill, process.platform, instructions?.env)
    const { mcpServers, orcaMcpServerNames, toolsKey } = await launchMcp.resolveAcpLaunchMcpServers(
      spec,
      deps.dataDirectory,
      mcp,
      { cwd, env: launched.env, envToDelete: launched.envToDelete, inherited }
    )
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    // A load restores the conversation's own model, and a stale role there would stop the agent
    // before it opens; resumed chats apply their model through the session instead.
    const model = spec.launchesWithModel && !head ? record.options?.model : undefined
    const visualsPack = acpVisualsLaunch(spec, instructions, visualsLoaded)
    const { cliDirs: additionalDirs } = visualsPack
    const args = [
      ...spec.args({ fullAccess, pluginDirs: skill?.pluginDirs ?? [], additionalDirs, model }),
      ...userArgs,
      ...(skill?.args ?? []),
      ...(instructions?.args ?? [])
    ]
    return {
      launch: {
        spec: effectiveSpec,
        sessionId: identity.sessionId,
        dataDirectory: deps.dataDirectory,
        ...(antigravityChatAuth ? { antigravityChatAuth } : {}),
        command,
        prefixArgs,
        args: [...prefixArgs, ...args],
        fullAccess,
        ...(allowUserOverrides ? {} : { allowUserOverrides: false }),
        ...visualsPack.fields,
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        orcaMcpServerNames,
        ...(tools.botId || basis.readOnly ? { botScopedMcp: true as const } : {}),
        ...(tools.hostMcpConfigAbsent && !tools.botId && !basis.readOnly
          ? { hostMcpConfigAbsent: true as const }
          : {}),
        ...(toolsKey ? { toolsKey } : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(tools.appBound ? { appBoundGrants: true as const } : {}),
        ...(model ? { launchModel: model } : {}),
        ...(record.options?.model || record.options?.effort
          ? { intendedOptions: { model: record.options.model, effort: record.options.effort } }
          : {}),
        ...(launchedVersion ? { version: launchedVersion } : {}),
        accountHome,
        ...(movedHome ? { launchedAccountHome: movedHome } : {}),
        ...(kept ? { kept } : {}),
        resume: await resolveAcpLaunchResume({
          agent: spec.agent,
          sessionId: identity.sessionId,
          dialect: spec.dialect,
          providerHandleChain: record.providerHandleChain,
          savedSession: deps.savedSession
        })
      },
      env: launchMcp.withDirectBridgedMcpEnv(
        spec,
        visualsPack.applyEnv(withSessionMcpToolsEnv(launched.env, tools))
      ),
      inheritedEnvToDelete: [
        ...launched.envToDelete,
        ...launchMcp.directBridgedMcpEnvToDelete(spec),
        ...visualsPack.envToDelete
      ]
    }
  })
}
