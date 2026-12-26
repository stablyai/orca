import type { AntigravityOrchestrationMcpGrant } from '../../runtime/orchestration/mcp-relay/antigravity-orchestration-mcp-contract'
import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/chat/antigravity-chat-auth-environment'
import { resolveAcpVersionedSpec } from './acp-launch-version'
import { botToolsOffInstruction } from '../../bots/tools/bot-launch-tools'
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

import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type * as contract from './acp-launch-contract'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import { homeBeforeFirstTurn } from './acp-launch-home-before-first-turn'
import { resolveAcpLaunchResume } from '../session/start/acp-session-reopen-failure'
import * as skillRoots from './acp-structured-launch-skill-roots'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { noteManagedServerUse } from '../../node-runtime/managed-runtime-release'
import {
  acpInstructionsWithVisuals,
  acpVisualsLaunch,
  canLoadAcpVisuals
} from './acp-visuals-instructions'
import { withAcpToolFreeFolder } from '../session/acp-tool-free-run'
export type { AcpToolFreeStore } from '../session/acp-tool-free-run'
export {
  acpProcessEnvironment,
  type AcpLaunchInvocation,
  type AcpLaunchInvocationDeps,
  type AcpLaunchSettings,
  type AcpStructuredLaunch,
  type AcpStructuredLaunchPartDeps
} from './acp-launch-invocation'
import {
  acpLaunchSettingsKey,
  resolveAcpLaunchUserOverrides,
  withOpenCodeBackgroundCompactionEnv,
  type AcpLaunchInvocation,
  type AcpLaunchInvocationDeps,
  type AcpStructuredLaunch,
  type AcpStructuredLaunchPartDeps
} from './acp-launch-invocation'

/** Resolve chats and probes consistently; optionally refresh once after a missing-program lookup. */
export const resolveAcpLaunchInvocation = (
  spec: contract.AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> =>
  resolveAgainAfterRefreshOnMissingProgram(
    () => readAcpLaunchInvocation(spec, accountHome, deps),
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory },
    deps.operation
  )

async function readAcpLaunchInvocation(
  agentSpec: contract.AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  const baseSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const launchEnv = deps.resolveLaunchEnv?.(baseSpec.agent)
  const env: Record<string, string> = baseSpec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, launchEnv, process.platform)
  )
  inheritWindowsDiscoveryPath(base, env)
  const commandSettings = deps.resolveCommandSettings?.()
  const settingsKey = commandSettings ? acpLaunchSettingsKey(baseSpec.agent, commandSettings) : null
  const isSettingsCurrent =
    deps.resolveCommandSettings && settingsKey !== null
      ? () => acpLaunchSettingsKey(baseSpec.agent, deps.resolveCommandSettings!()) === settingsKey
      : undefined
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const scrubbed =
    spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth, launchEnv) ?? []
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
  inheritWindowsDiscoveryPath(env, resolved.env)
  const kept =
    deps.chat !== undefined &&
    acpSpecRelays(spec) &&
    keptRunningProviderRelayPid(deps.chat) !== null
  let invocation: StructuredAgentCommand & { version?: string; kept?: contract.AcpKeptLaunch }
  try {
    invocation = {
      ...(await resolveAcpLaunchCommand(spec, resolved.env, { ...deps, commandSettings })),
      ...(kept ? { kept: 'running' } : {})
    }
  } catch (error) {
    if (!kept) {
      throw error
    }
    invocation = { command: spec.command, prefixArgs: [], kept: 'only' }
  }
  assertStructuredAgentResolutionCurrent(deps.operation)
  const defaultEnv = commandSettings?.agentDefaultEnv?.[spec.agent]
  const baseInvocation = {
    ...invocation,
    ...resolved,
    ...(defaultEnv ? { defaultEnv } : {}),
    ...(auth ? { antigravityChatAuth: auth } : {}),
    ...(isSettingsCurrent ? { isSettingsCurrent } : {}),
    spec
  }
  const authSnapshot = spec.captureAuthSnapshot?.(baseInvocation)
  return authSnapshot ? { ...baseInvocation, authSnapshot } : baseInvocation
}

async function resolveAntigravityOrchestrationMcpLaunch(
  spec: contract.AcpLaunchSpec,
  basis: {
    readOnly: unknown
    toolFree: boolean
    orchestrationMcp?: () => Promise<AntigravityOrchestrationMcpGrant | null>
  },
  mcpServers: NonNullable<AcpStructuredLaunch['mcpServers']>,
  visualsFields: ReturnType<typeof acpVisualsLaunch>['fields'],
  toolsAppBound: boolean | undefined
) {
  const orchestrationMcp =
    spec.agent === 'antigravity' && !basis.readOnly && !basis.toolFree
      ? ((await basis.orchestrationMcp?.()) ?? null)
      : null
  const allMcpServers = orchestrationMcp ? [...mcpServers, orchestrationMcp.server] : mcpServers
  const prevRelease = visualsFields.release
  const launchFields = orchestrationMcp
    ? {
        ...visualsFields,
        release: async () => {
          orchestrationMcp.release()
          await prevRelease?.()
        }
      }
    : visualsFields
  return {
    launchFields,
    ...(allMcpServers.length > 0 ? { mcpServers: allMcpServers } : {}),
    ...(orchestrationMcp
      ? {
          orcaOrchestrationMcp: {
            serverName: orchestrationMcp.serverName,
            role: orchestrationMcp.role
          }
        }
      : {}),
    // A token this app's tool relay issued for this run ends with it, so the agent does too.
    ...(toolsAppBound || orchestrationMcp ? { appBoundGrants: true as const } : {})
  }
}

export function acpStructuredLaunchPart(
  agentSpec: contract.AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return withAcpToolFreeFolder(deps, async (basis, identity) => {
    const { record } = basis
    const movedHome = await homeBeforeFirstTurn(agentSpec, record, basis, deps.dataDirectory)
    const accountHome = movedHome ?? record.accountHome
    const invocation = await resolveAcpLaunchInvocation(agentSpec, accountHome, {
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
    const { env, envToDelete, command, prefixArgs, defaultEnv, spec } = invocation
    const { antigravityChatAuth } = invocation
    noteManagedServerUse(spec.agent, spec.managedRuntime, invocation.version)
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
    const own = await basis.instructions(linkedSkillsSection(linked, unloaded))
    const delivered = await acpInstructionsWithVisuals(
      spec,
      deps,
      {
        sessionId: identity.sessionId,
        fullAccess,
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
    const withInstructions = overlayLaunchEnvironment(
      afterSkill,
      process.platform,
      instructions?.env,
      fullAccess ? spec.fullAccessEnv : undefined
    )
    const launched = withOpenCodeBackgroundCompactionEnv(withInstructions, {
      agent: spec.agent,
      version: launchedVersion,
      backgroundCompaction: deps.backgroundCompaction,
      inherited
    })
    const { mcpServers, orcaMcpServerNames, toolsKey } = await launchMcp.resolveAcpLaunchMcpServers(
      spec,
      deps.dataDirectory,
      mcp,
      { cwd, env: launched.env, envToDelete: launched.envToDelete, inherited }
    )
    const visualsPack = acpVisualsLaunch(spec, instructions, visualsLoaded)
    const { cliDirs: additionalDirs } = visualsPack
    const resume = await resolveAcpLaunchResume({
      agent: spec.agent,
      sessionId: identity.sessionId,
      dialect: spec.dialect,
      providerHandleChain: record.providerHandleChain,
      savedSession: deps.savedSession
    })
    const orchestrationLaunch = await resolveAntigravityOrchestrationMcpLaunch(
      spec,
      basis,
      mcpServers,
      visualsPack.fields,
      tools.appBound
    )
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    // A load restores the conversation's own model, and a stale role there would stop the agent
    // before it opens; resumed chats apply their model through the session instead.
    const model = spec.launchesWithModel && !head ? record.options?.model : undefined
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
        ...(invocation.configuredProgram
          ? { configuredProgram: invocation.configuredProgram }
          : {}),
        ...(defaultEnv ? { defaultEnv } : {}),
        ...(invocation.authSnapshot ? { authSnapshot: invocation.authSnapshot } : {}),
        ...(invocation.isSettingsCurrent
          ? { isSettingsCurrent: invocation.isSettingsCurrent }
          : {}),
        args: [...prefixArgs, ...args],
        fullAccess,
        ...(allowUserOverrides ? {} : { allowUserOverrides: false }),
        ...orchestrationLaunch.launchFields,
        ...(orchestrationLaunch.mcpServers ? { mcpServers: orchestrationLaunch.mcpServers } : {}),
        orcaMcpServerNames,
        ...(orchestrationLaunch.orcaOrchestrationMcp
          ? { orcaOrchestrationMcp: orchestrationLaunch.orcaOrchestrationMcp }
          : {}),
        ...(tools.botId || basis.readOnly ? { botScopedMcp: true as const } : {}),
        ...(tools.hostMcpConfigAbsent && !tools.botId && !basis.readOnly
          ? { hostMcpConfigAbsent: true as const }
          : {}),
        ...(toolsKey ? { toolsKey } : {}),
        ...(orchestrationLaunch.appBoundGrants ? { appBoundGrants: true as const } : {}),
        ...(model ? { launchModel: model } : {}),
        ...(record.options?.model || record.options?.effort
          ? { intendedOptions: { model: record.options.model, effort: record.options.effort } }
          : {}),
        ...(launchedVersion ? { version: launchedVersion } : {}),
        ...(launched.backgroundCompactionApplied !== undefined
          ? { backgroundCompactionApplied: launched.backgroundCompactionApplied }
          : {}),
        accountHome,
        ...(movedHome ? { launchedAccountHome: movedHome } : {}),
        ...(kept ? { kept } : {}),
        resume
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
