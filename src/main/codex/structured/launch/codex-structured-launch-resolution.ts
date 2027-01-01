import { allowedAgentPermission } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { withoutBlockedFullAccessWords } from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import { checkNamedEnvironment } from '../../../codex-accounts/runtime-home/routing/named-codex-launch-home'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'

import { sharedCodexServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import { waitForConfirmedCodexThreadUnload } from '../../app-server/codex-thread-closings'
import { KeptProviderRelayUnreachableError } from '../../../provider-relay/app-provider-relays'
import { deliverHostMcpServers } from '../../../mcp-servers/session-host-mcp-delivery'
import { pooledRelayRunOf as codexPooledRunOf } from '../../../provider-relay/provider-relay-pooled-runs'
import { pinProviderRelayFront } from '../../../provider-relay/provider-relay-front-pins'
import { agentOwnMcpServerNames } from '../../../mcp-servers/agent-own-mcp-server-names'
import { withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import { pathEnvRelativeTo } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  assertStructuredAgentResolutionCurrent,
  resolutionSignal,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
// How a durable session record becomes a Codex process launch.
//
// Every input except the account is read back from the record the store already made durable,
// not from the call that triggered spawn. A client that attaches twice must land in the same
// working directory, and a resume must name the thread this session actually proved — never one
// a caller asks for, which is how a resume becomes a fork wearing a resume's name. The account
// follows the selection, as Claude chats do.

import {
  agentSessionAccountHomesEqual,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  resolvePreparedAccount,
  wantedCodexTarget,
  type CodexPreparedLaunchAccount
} from './codex-structured-launch-account'
export { codexRunAccount } from './codex-structured-launch-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { moveCodexThreadIntoAccountHome } from '../../history/resume/codex-thread-account-move'
import {
  activeCodexLineageThreadIds,
  agentSessionProviderHandleChainFitsFork,
  agentSessionProviderHandleChainHead
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import * as launchArgs from './codex-structured-launch-args'
import { codexUntrustedFolderThreadConfig } from './codex-structured-workspace-trust'
import type { StructuredChatWorkspaceTrust } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { codexReadOnlyThreadConfig } from '../prompts/codex-read-only-thread-config'

import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { linkedSkillsSection } from '../../../native-chat/native-chat-skill-roots'
import {
  nothingExchangedOn,
  type SavedProviderTurnReads
} from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import { readWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'

export type CodexStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  savedSession: SavedProviderTurnReads
  /** The selected account's home, prepared for this start in `launchDirectory`; null keeps the record's. */
  prepareLaunchAccountHome?: (
    record: AgentSessionRecord,
    launchDirectory: string,
    accountFence?: AgentSessionAccountHome,
    targetAccount?: TargetAccount
  ) => Promise<AgentSessionAccountHome | CodexPreparedLaunchAccount | null>
  resolveCommand?: (options?: {
    pathEnv?: string | null
    homePath?: string
    signal?: AbortSignal
  }) => Promise<StructuredAgentCommand> | StructuredAgentCommand
  /** Threads share pooled app-servers, which the terminal daemon doesn't run. */
  sharedServers?: () => boolean
  /** This host's folder-trust choices; absent leaves trust to Codex. */
  workspaceTrust?: StructuredChatWorkspaceTrust
  /** This host's opt-in to Codex async compaction, read at each thread start/resume. */
  backgroundCompaction?: () => boolean
}

export type CodexStructuredInvocationDeps = Pick<
  CodexStructuredLaunchPartDeps,
  'resolveCommand'
> & {
  signal?: AbortSignal
  operation?: StructuredAgentResolutionOperation
  /** Fresh spawn environment, never persisted in the session record. */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Refresh after a missing binary; absence disables retry. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolve relative PATH entries from the spawn directory; defaults to Orca's cwd. */
  resolveWorkingDirectory?: () => Promise<string> | string
}

/** The resolver's own shape, so a renamed field can't silently read as absent. */
type CodexStructuredInvocation = StructuredAgentCommand & {
  environment: NodeJS.ProcessEnv | undefined
}

/** Keep session launches and catalog probes on the same binary/environment resolution path. */
export function resolveCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readCodexStructuredInvocation(deps),
    deps.refreshEnvironmentAfterMiss,
    {
      env: ({ environment }) => environment,
      cwd: deps.resolveWorkingDirectory,
      signal: resolutionSignal(deps.signal, deps.operation)
    },
    deps.operation
  )
}

async function readCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  const signal = resolutionSignal(deps.signal, deps.operation)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const environment = await waitForPromiseWithSignal(
    Promise.resolve(deps.resolveEnvironment?.()),
    signal
  )
  assertStructuredAgentResolutionCurrent(deps.operation)
  const cwd = await waitForPromiseWithSignal(
    Promise.resolve(deps.resolveWorkingDirectory?.()),
    signal
  )
  assertStructuredAgentResolutionCurrent(deps.operation)
  signal?.throwIfAborted()
  const pathEnv = pathEnvRelativeTo(
    readWindowsDiscoveryPath(environment) ?? environment?.PATH ?? environment?.Path,
    cwd ?? process.cwd()
  )
  const homePath = environment?.HOME ?? environment?.USERPROFILE
  const options = {
    pathEnv,
    ...(homePath ? { homePath } : {}),
    ...(signal ? { signal } : {})
  }
  const invocation = deps.resolveCommand
    ? await waitForPromiseWithSignal(Promise.resolve(deps.resolveCommand(options)), signal)
    : { command: await resolveCodexCommandAsync(options), prefixArgs: [] }
  return { ...invocation, environment }
}

export function withLaunchModel(
  resolved: CodexStructuredLaunch,
  options: Readonly<Record<string, string>> | undefined
): CodexStructuredLaunch {
  if (options === undefined) {
    return resolved
  }
  const { model: _savedNextModel, ...settings } = resolved
  return { ...settings, ...(options.model ? { model: options.model } : {}) }
}

/** Derive resume identity from the durable record and the account from the selection. */
export function codexStructuredLaunchPart(
  deps: CodexStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<CodexStructuredLaunch> {
  return async (basis) => {
    const { record } = basis
    const recordHome = requireLegacyAgentSessionAccountHome(record.accountHome)
    const {
      command,
      prefixArgs: resolvedPrefixArgs,
      configuredProgram
    } = await resolveCodexStructuredInvocation({
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: basis.launchDirectory,
      resolveEnvironment: basis.environment
    })
    const environment = await basis.environment()
    if (basis.targetAccount) {
      await checkNamedEnvironment(basis, environment)
    }
    const args = launchArgs.codexStructuredLaunchArgs(await deps.resolveLaunchArgs())
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const resumeThreadId = head?.handle.nativeId ?? null
    const rewindPhase = record.rewind?.phase
    const copyBlocked =
      rewindPhase === 'prepared' ||
      rewindPhase === 'provider-succeeded' ||
      !agentSessionProviderHandleChainFitsFork(record.providerHandleChain)
    const priorThreadIds = activeCodexLineageThreadIds(record.providerHandleChain)
    // Match the first turn's model to avoid duplicate prompt injection on a model switch.
    const model = record.options?.model
    const visuals = await basis.visuals()
    const launchDirectory = await basis.launchDirectory()
    const selection = await deps.prepareLaunchAccountHome?.(
      record,
      launchDirectory,
      basis.accountFence,
      wantedCodexTarget(basis)
    )
    const prepared = await resolvePreparedAccount(basis, selection, environment)
    const { accountHome, codexHome, launchAccount, checkNamed } = prepared
    const current = () =>
      basis.start?.current() !== false && basis.targetAccount?.current() !== false
    const placed = codexPooledRunOf(record.sessionId)
    const kept =
      placed !== null &&
      (basis.start
        ? await sharedCodexServerPool().preparePlacedRun(
            record.sessionId,
            { launchAccount, launch: { env: { CODEX_HOME: codexHome } } },
            basis.start,
            resumeThreadId
          )
        : true)
    if (!current()) {
      throw new Error('Codex launch superseded')
    }
    const moving = !agentSessionAccountHomesEqual(accountHome, recordHome)
    if (!kept && !basis.start?.passive && resumeThreadId && moving) {
      if (!(await waitForConfirmedCodexThreadUnload(resumeThreadId))) {
        throw new KeptProviderRelayUnreachableError(record.sessionId, 'tree-close-unproven')
      }
      if (!current()) {
        throw new Error('Codex launch superseded')
      }
      await moveCodexThreadIntoAccountHome({
        checkNamed,
        threadId: resumeThreadId,
        fromHome: recordHome.path,
        toHome: accountHome.path
      })
    }
    const linkedSkills = await basis.linkedSkills()
    const developerInstructions = await basis.instructions(linkedSkillsSection(linkedSkills, []))
    // Codex merges a same-named server from Orca into one of its own, so that one runs alone.
    // Its tools may take the daemon's front unless the run is kept on a shared server, which has
    // none; a launch given one runs on its own relayed app-server even with sharing on (opener).
    // A passive reattach asks too: without a front, a kept agent's tools read as ending with this app.
    const offered = await basis.toolServers(!configuredProgram && !kept)
    const tools = await deliverHostMcpServers(record.sessionId, 'Codex', offered, async () => [
      ...(await agentOwnMcpServerNames(
        'codex',
        { ...environment, CODEX_HOME: codexHome, ORCA_CODEX_HOME: undefined },
        launchDirectory
      )),
      ...launchArgs.codexArgsMcpServerNames(args)
    ])
    // A front only the skipped host servers needed isn't this launch's: it may share a server.
    if (offered.front !== null && !tools.usesRelay) {
      pinProviderRelayFront(record.sessionId, null)
    }
    const toolsConfig = basis.readOnly
      ? codexReadOnlyThreadConfig(basis.readOnly)
      : tools.servers.length > 0
        ? await import('../../../bots/tools/bot-tools-codex').then(
            async ({ codexBotToolsThreadConfig, readCodexStdioToolNames }) =>
              codexBotToolsThreadConfig(
                tools,
                await readCodexStdioToolNames(codexHome),
                record.sessionId
              )
          )
        : null
    const untrusted = await codexUntrustedFolderThreadConfig(
      deps.workspaceTrust,
      record.location,
      launchDirectory,
      codexHome
    )
    const threadConfig = toolsConfig || untrusted ? { ...toolsConfig, ...untrusted } : null
    // Codex saves a thread at its first turn; one that exchanged a turn lost its history, not nothing.
    // Turns written since this thread's creation fence ran on it, even before Codex echoed the send.
    // Ephemeral read-only threads are never saved to disk, so a cold retry always replaces them.
    const supersedeIfUnsaved =
      resumeThreadId !== null &&
      head?.origin === 'created' &&
      (basis.readOnly !== null ||
        (await nothingExchangedOn(
          deps.savedSession,
          record.sessionId,
          resumeThreadId,
          head.mintedAtFence
        )))
    // Again after the waits: a team rule can arrive while the launch resolves.
    const prefixArgs = withoutBlockedFullAccessWords('codex', resolvedPrefixArgs, configuredProgram)
    return {
      launch: {
        command,
        prefixArgs,
        // A custom command may be a wrapper that depends on its folder; it never shares a server.
        ...(configuredProgram ? { customCommand: true } : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(tools.appBound ? { appBoundGrants: true as const } : {}),
        args: launchArgs.codexAppServerArgs(
          prefixArgs,
          codexHome,
          args,
          Boolean(basis.readOnly),
          launchAccount.route === 'managed'
        ),
        codexHome: accountHome.path,
        launchAccount,
        ...(checkNamed ? { checkNamed } : {}),
        resumeThreadId,
        ...(priorThreadIds.length > 0 ? { priorThreadIds } : {}),
        ...(copyBlocked ? { copyBlocked } : {}),
        ...(supersedeIfUnsaved ? { supersedeIfUnsaved } : {}),
        // Own settings leaves a new thread to config and a resumed thread to its saved policy.
        ...(basis.permissionMode === 'own'
          ? {}
          : {
              permissionPolicy: codexStructuredPermissionPolicy(
                allowedAgentPermission(basis.permissionMode ?? 'ask')
              )
            }),
        ...(model ? { model } : {}),
        ...(developerInstructions ? { developerInstructions } : {}),
        ...(visuals ? { visuals } : {}),
        // Refused even empty: a project linked later must then reach it as a list with paths.
        ...(linkedSkills.root
          ? {
              linkedSkillsRoot: linkedSkills.root.skillsRoot,
              linkedSkillsRefused: () =>
                basis.linkedSkillsRefused(linkedSkillsSection(linkedSkills, linkedSkills.projects))
            }
          : {}),
        ...(threadConfig ? { threadConfig } : {}),
        ...(basis.readOnly && threadConfig ? { readOnly: basis.readOnly } : {}),
        ...(basis.readOnly ? { ephemeral: true as const } : {}),
        ...(!basis.readOnly && deps.backgroundCompaction?.() === true
          ? { backgroundCompaction: true as const }
          : {})
      },
      env: withNativeChatVisualsEnv(
        withSessionMcpToolsEnv(
          { ...environment, ...(accountHome.path ? { CODEX_HOME: accountHome.path } : {}) },
          tools
        ),
        visuals
      ),
      commandEnv: tools.commandEnv,
      // Clear inherited scratch paths that may belong to another chat.
      inheritedEnvToDelete: [
        ...(visuals ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ],
      cliRuntimeCommand: command
    }
  }
}
