import { claudeBotSessionOptions } from './claude-bot-session-options'
import { withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import {
  prepareClaudeAccountWithProvider,
  resolveClaudeBotProviderBinding,
  resolveClaudeProbeEnvWithProvider
} from './claude-bot-provider-launch'
import {
  isBotProviderIsolatedConfigPath,
  isBotProviderIsolatedRecord
} from '../../../bots/bot-provider-session-binding'
import { BotProviderError } from '../../../../shared/bots/bot-provider-errors'
import { assertStructuredAgentResolutionCurrent } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  agentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import { keptClaudeAgentAccountHome } from '../../relay/claude-kept-agent-account'
import { claudeStructuredPermissionOptions } from './claude-structured-permission-options'
import {
  agentSessionProviderHandleKey,
  agentSessionProviderHandleRoot,
  claudeProviderHandleLeafUuid
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  claudeChildEnvAsync,
  claudeProbeEnvAsync,
  resolveClaudeChildEnvSources,
  type ClaudeChildEnvSources,
  type ClaudeEnvDeps
} from './claude-structured-child-env'
import { withClaudeArtifactDefault } from './claude-artifact-env'
import {
  CLAUDE_DEFAULT_SETTING_SOURCES,
  CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES,
  claudeDiscoveryOptions,
  filterProviderIsolatedClaudeArgs
} from './claude-discovery-options'
import { claudeInChromeDefaultArgs } from '../../configuration/claude-in-chrome-default'
import { claudeOwnServerNames } from '../../../bots/bot-tools-claude'
import {
  deliverHostMcpServers,
  noteSessionIgnoresHostMcp
} from '../../../mcp-servers/session-host-mcp-delivery'
import { noteClaudeMcpConfigRefused } from '../../../mcp-servers/mcp-agent-problems'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import { withNativeChatVisualsEnv } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import {
  claudeLaunchResumesTranscript,
  claudeRewindForkLaunchOptions
} from './claude-structured-launch-home'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { claudeSessionIdForOrcaSession } from '../lifecycle/claude-structured-session-id'
import { pendingAgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type {
  ClaudeStructuredInvocation,
  ClaudeStructuredLaunch,
  ClaudeStructuredLaunchPartDeps,
  ClaudeStructuredSdkOptions
} from './claude-structured-launch-types'

export type {
  ClaudeStructuredInvocation,
  ClaudeStructuredLaunch,
  ClaudeStructuredLaunchPartDeps,
  ClaudeStructuredSdkOptions
}

export const CLAUDE_SESSION_STATE_EVENTS_ENV = 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS'

/** Replay acknowledgements require an explicit flag; the SDK supplies the other transport flags. */
export const CLAUDE_STRUCTURED_BASE_OPTIONS: ClaudeStructuredSdkOptions = {
  includePartialMessages: true,
  // Keep the SDK on Claude Code's own system-prompt contract.
  systemPrompt: { type: 'preset', preset: 'claude_code' },
  settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],
  supportedDialogKinds: [],
  extraArgs: { 'replay-user-messages': null }
}

/** Share binary/env resolution with catalog probes; inherited env drift heals on refresh. */
export async function resolveClaudeStructuredInvocation(
  deps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'>,
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  /** Already resolved by a caller that needed them earlier; read again otherwise. */
  resolvedSources?: ClaudeChildEnvSources,
  options?: Parameters<typeof claudeChildEnvAsync>[2]
): Promise<ClaudeStructuredInvocation> {
  const sources = resolvedSources ?? (await resolveClaudeChildEnvSources(deps))
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  const auth = await deps.resolveAuthPolicy()
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  // Preserve proxy credentials alongside ANTHROPIC_BASE_URL for every account.
  const env = await claudeChildEnvAsync(sources, decorateEnv, options)
  assertStructuredAgentResolutionCurrent(deps.operation)
  deps.signal?.throwIfAborted()
  return { command: sources.command, prefixArgs: sources.prefixArgs, env, account: auth.account }
}

export function claudeStructuredLaunchPart(
  deps: ClaudeStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return async (basis, identity) => {
    const { record } = basis
    // Resolve independent Bot provider first: incomplete provider config or unresolved lineage fails closed before host auth runs.
    const providerPlan =
      basis.botProviderPlan !== undefined
        ? basis.botProviderPlan
        : ((await deps.resolveBotProviderLaunch?.(record)) ?? null)
    if (
      !providerPlan &&
      basis.botProviderPlan === undefined &&
      !deps.resolveBotProviderLaunch &&
      isBotProviderIsolatedRecord(record)
    ) {
      throw new BotProviderError(
        'missing_provider_config',
        `Session "${record.sessionId}" is bound to an isolated Bot provider profile, but no provider resolver is installed; refusing to fall back to host default authentication.`,
        { executionHostId: record.location.executionHostId }
      )
    }
    const keptHome = providerPlan ? null : keptClaudeAgentAccountHome(record)
    const safeKeptHome =
      keptHome && !isBotProviderIsolatedConfigPath(keptHome.path) ? keptHome : null
    const accountHome = providerPlan
      ? agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, providerPlan.isolatedConfigDir)
      : (safeKeptHome ?? requireLegacyAgentSessionAccountHome(record.accountHome))
    const router = providerPlan ? undefined : getClaudeProfileRouter()
    const active = activeProviderContext(record)
    const head = active.head?.handle ?? null
    if (
      head &&
      (!identity.providerHandle ||
        agentSessionProviderHandleRoot(identity.providerHandle) !==
          agentSessionProviderHandleRoot(head))
    ) {
      throw new Error('claude durable resume identity changed before spawn')
    }
    const fork = pendingAgentSessionRewindFork(record.rewind, head?.nativeId)
    const providerSessionId = fork
      ? fork.sessionId
      : head
        ? head.nativeId
        : claudeSessionIdForOrcaSession(
            identity.sessionId,
            active.pendingClear ? record.providerContextBoundary?.operationId : undefined
          )
    const continuesChain = head?.nativeId === providerSessionId
    const cwd = await basis.launchDirectory()
    const envDeps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'> = {
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      resolveEnv: () => basis.launchEnv(),
      resolveInheritedEnv: basis.baseEnvironment,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: () => cwd,
      resolveAuthPolicy: deps.resolveAuthPolicy
    }
    const sources = await resolveClaudeChildEnvSources(envDeps)
    // Overlap the version probe with remaining launch preparation.
    const probeEnv = await claudeProbeEnvAsync(sources)
    const probeLaunch = {
      command: sources.command,
      prefixArgs: providerPlan
        ? filterProviderIsolatedClaudeArgs(sources.prefixArgs)
        : sources.prefixArgs,
      cwd,
      env: await resolveClaudeProbeEnvWithProvider(providerPlan, router, probeEnv, accountHome.path)
    }
    const launchFlags = resolveClaudeLaunchFlags(
      { ...deps, prepareVisuals: basis.visuals },
      record.sessionId,
      probeLaunch
    )
    const launchArgs = await deps.resolveLaunchArgs()
    const { thinkingDisplayArgs, visuals, promptSuggestions, refused } = await launchFlags
    noteClaudeMcpConfigRefused(refused.mcpConfig)
    // Refused, Orca's servers go nowhere this launch, so no list edit is this chat's.
    noteSessionIgnoresHostMcp(basis.record.sessionId, refused.mcpConfig)
    const linked = await basis.linkedSkills()
    const discovery = claudeDiscoveryOptions({
      configuredArgs: launchArgs,
      ...(deps.attachmentDirectory ? { attachmentDirectory: deps.attachmentDirectory } : {}),
      visuals: visuals && {
        pluginDir: visuals.pluginDir,
        scratchDirectory: visuals.visuals.folder
      },
      linkedRoot: linked.root,
      ...(providerPlan
        ? {
            settingSources: CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES,
            stripSettingsArg: true,
            isolateProviderArgs: true
          }
        : {})
    })
    const permission = claudeStructuredPermissionOptions(basis.permissionMode ?? 'ask')
    // --resume fails without a transcript; --session-id collides with an existing one.
    const leafUuid = head && continuesChain ? claudeProviderHandleLeafUuid(head) : null
    const resumes = async (claudeConfigDir: string): Promise<boolean> =>
      (head !== null || active.pendingClear) &&
      (await claudeLaunchResumesTranscript({
        router,
        leafUuid,
        providerSessionId,
        claudeConfigDir,
        recordHome: accountHome.path,
        cwd,
        hasTranscript: deps.hasTranscript,
        ...(providerPlan ? { requireTranscriptInTargetHome: true } : {})
      }))
    // Fixed homes can be checked before the final account-routing recheck.
    const resumedWithoutRouter = router
      ? undefined
      : await resumes(providerPlan ? providerPlan.isolatedConfigDir : accountHome.path)
    // Resolve auth after awaited launch preparation; account routing is rechecked below.
    // Claude's agent runs under the terminal daemon wherever it can.
    const tools = await basis.toolServers(true)
    const {
      command,
      prefixArgs: rawPrefixArgs,
      env: baseEnv
    } = await resolveClaudeStructuredInvocation(
      envDeps,
      (base) =>
        withNativeChatVisualsEnv(
          {
            ...withClaudeArtifactDefault(base),
            // The turn translator relies on Claude's authoritative idle frame when no result arrives.
            [CLAUDE_SESSION_STATE_EVENTS_ENV]: '1'
          },
          visuals?.visuals ?? null
        ),
      sources,
      { runtimeOnPath: false }
    )
    const prefixArgs = providerPlan
      ? filterProviderIsolatedClaudeArgs(rawPrefixArgs)
      : rawPrefixArgs
    const preparedAccount = await prepareClaudeAccountWithProvider(
      providerPlan,
      router,
      baseEnv,
      accountHome.path,
      refused.envToDelete
    )
    const { accountRecipe, effectiveBaseEnv, effectiveRecordHome, launchHome, launchEnv } =
      preparedAccount
    const chromeArgs = await claudeInChromeDefaultArgs(launchEnv, [...prefixArgs, ...launchArgs])
    const resumesTranscript = resumedWithoutRouter ?? (await resumes(launchHome))
    const rewindForkOptions = await claudeRewindForkLaunchOptions({
      fork,
      resumesTranscript,
      router,
      claudeConfigDir: launchHome,
      recordHome: effectiveRecordHome,
      cwd,
      hasTranscript: deps.hasTranscript,
      ...(providerPlan ? { requireTranscriptInTargetHome: true } : {})
    })
    const offered = refused.mcpConfig ? tools.beside(tools.hostNames).tools : tools
    const delivered = await deliverHostMcpServers(record.sessionId, 'Claude Code', offered, () =>
      claudeOwnServerNames(launchEnv.CLAUDE_CONFIG_DIR?.trim() || null, cwd)
    )
    const botProviderBinding = resolveClaudeBotProviderBinding(providerPlan)
    const env = withSessionMcpToolsEnv(effectiveBaseEnv, delivered)
    return {
      launch: {
        pathToClaudeCodeExecutable: command,
        prefixArgs,
        account: accountRecipe.route === 'managed' ? 'managed' : 'system',
        accountRecipe,
        options: {
          ...CLAUDE_STRUCTURED_BASE_OPTIONS,
          ...permission,
          ...discovery,
          ...(await claudeBotSessionOptions(basis, linked.projects, delivered, refused)),
          ...(providerPlan ? { strictMcpConfig: true } : {}),
          ...(providerPlan?.effectiveModel ? { model: providerPlan.effectiveModel } : {}),
          ...(promptSuggestions ? { promptSuggestions } : {}),
          extraArgs: {
            ...discovery.extraArgs,
            ...CLAUDE_STRUCTURED_BASE_OPTIONS.extraArgs,
            ...permission.extraArgs,
            ...thinkingDisplayArgs,
            ...chromeArgs
          },
          ...(resumesTranscript
            ? { resume: providerSessionId }
            : { sessionId: providerSessionId, ...rewindForkOptions })
        },
        claudeConfigDir: launchHome,
        providerSessionId,
        resumeLeafUuid: resumesTranscript ? leafUuid : null,
        resumesTranscript,
        cliFlag: async (flag, ...budget) =>
          deps.cliFlags ? deps.cliFlags.check(flag, probeLaunch, ...budget) : 'unknown',
        continuesChain,
        readOnly: basis.readOnly,
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(delivered.appBound ? { appBoundGrants: true as const } : {}),
        ...(providerPlan ? { omitClaudeEntrypoint: true as const } : {}),
        botProviderBinding,
        ...(sources.configuredProgram ? { configuredProgram: sources.configuredProgram } : {}),
        ...(fork && head && !continuesChain
          ? { forkedFromKey: agentSessionProviderHandleKey(head) }
          : {})
      },
      env,
      inheritedEnvToDelete: preparedAccount.inheritedEnvToDelete,
      // The agent runtime follows Orca's CLI directory on PATH so another orca cannot shadow it.
      cliRuntimeCommand: command
    }
  }
}
