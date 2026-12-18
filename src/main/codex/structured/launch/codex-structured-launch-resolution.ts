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
  verifyCodexLaunchAccountBinding,
  type CodexPreparedLaunchAccount
} from './codex-structured-launch-account'
export {
  classifyPreparedCodexLaunchAccount,
  codexRunAccount,
  type CodexPreparedLaunchAccount
} from './codex-structured-launch-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { moveCodexThreadIntoAccountHome } from '../../history/resume/codex-thread-account-move'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import { codexArgsMcpServerNames, codexStructuredLaunchArgs } from './codex-structured-launch-args'
import { codexReadOnlyThreadConfig } from '../prompts/codex-read-only-thread-config'
import { codexOrcaHooksOffArgs } from './codex-structured-orca-hooks-off'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { linkedSkillsSection } from '../../../native-chat/native-chat-skill-roots'
import {
  nothingExchangedOn,
  type SavedProviderTurnReads
} from '../../../native-chat/agent-session-journal/journal-provider-turn-saved'
import { codexProfileHomeBinding } from '../../configuration/homes/codex-profile-home-binding'
import {
  CODEX_PROFILE_HOME_BINDING_OPTION_ID,
  CODEX_PROFILE_SESSION_OPTION_ID
} from '../../../../shared/agent-launch/startup/codex-profile'
import { readCodexProfileThreadConfig } from './codex-profile-thread-config'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

export type CodexStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  savedSession: SavedProviderTurnReads
  /** The selected account's home, prepared for this start in `launchDirectory`; null keeps the record's. */
  prepareLaunchAccountHome?: (
    record: AgentSessionRecord,
    launchDirectory: string
  ) => Promise<AgentSessionAccountHome | CodexPreparedLaunchAccount | null>
  resolveCommand?: (options?: {
    pathEnv?: string | null
    homePath?: string
    signal?: AbortSignal
  }) => Promise<StructuredAgentCommand> | StructuredAgentCommand
  /** Threads share pooled app-servers, which the terminal daemon doesn't run. */
  sharedServers?: () => boolean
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
export type CodexStructuredInvocation = StructuredAgentCommand & {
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
  const pathEnv = pathEnvRelativeTo(environment?.PATH ?? environment?.Path, cwd ?? process.cwd())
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
    const { command, prefixArgs, configuredProgram } = await resolveCodexStructuredInvocation({
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: basis.launchDirectory,
      resolveEnvironment: basis.environment
    })
    const environment = await basis.environment()
    const args = codexStructuredLaunchArgs(await deps.resolveLaunchArgs())
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const resumeThreadId = head?.handle.nativeId ?? null
    // Match the first turn's model to avoid duplicate prompt injection on a model switch.
    const model = record.options?.model
    const visuals = await basis.visuals()
    const launchDirectory = await basis.launchDirectory()
    const preparedSelection = await deps.prepareLaunchAccountHome?.(record, launchDirectory)
    const preparedAccount: CodexPreparedLaunchAccount | null =
      preparedSelection && 'home' in preparedSelection ? preparedSelection : null
    const selectedHome =
      preparedSelection && 'home' in preparedSelection ? preparedSelection.home : preparedSelection
    const accountHome = selectedHome
      ? requireLegacyAgentSessionAccountHome(selectedHome)
      : recordHome
    const codexHome = accountHome.path || environment?.CODEX_HOME || getSystemCodexHomePath()
    const launchAccount = verifyCodexLaunchAccountBinding(preparedAccount, codexHome)
    const moving =
      resumeThreadId &&
      selectedHome &&
      !agentSessionAccountHomesEqual(selectedHome, record.accountHome)
    const profile = record.options?.[CODEX_PROFILE_SESSION_OPTION_ID]
    const binding = record.options?.[CODEX_PROFILE_HOME_BINDING_OPTION_ID]
    if (
      profile &&
      !resumeThreadId &&
      binding !== undefined &&
      binding !== codexProfileHomeBinding(codexHome, launchAccount.accountId)
    ) {
      throw new Error('The Codex account changed. Choose the profile again before launching.')
    }
    const profileConfig = profile
      ? await readCodexProfileThreadConfig(codexHome, profile, moving ? recordHome.path : undefined)
      : null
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
    if (basis.start?.current() === false) {
      throw new Error('Codex launch superseded')
    }
    if (moving && !kept && !basis.start?.passive) {
      if (!(await waitForConfirmedCodexThreadUnload(resumeThreadId))) {
        throw new KeptProviderRelayUnreachableError(record.sessionId, 'tree-close-unproven')
      }
      if (basis.start?.current() === false) {
        throw new Error('Codex launch superseded')
      }
      await moveCodexThreadIntoAccountHome({
        threadId: resumeThreadId,
        fromHome: recordHome.path,
        toHome: accountHome.path
      })
    }
    const linkedSkills = await basis.linkedSkills()
    const developerInstructions = await basis.instructions(
      linkedSkillsSection(linkedSkills.projects, [])
    )
    // The profile's servers reach the thread as its config, so they are the owner's as config.toml's are.
    const profileServers = asRecord(profileConfig?.mcp_servers) ?? {}
    const profileStdioNames = Object.keys(profileServers).filter(
      (name) => asRecord(profileServers[name])?.command !== undefined
    )
    // Codex merges a same-named server from Orca into one of its own, so that one runs alone.
    // Its tools may take the daemon's front unless the run is kept on a shared server, which has
    // none; a launch given one runs on its own relayed app-server even with sharing on (opener).
    const offered = await basis.toolServers(!configuredProgram && !kept && !basis.start?.passive)
    const tools = await deliverHostMcpServers(record.sessionId, 'Codex', offered, async () => [
      ...(await agentOwnMcpServerNames(
        'codex',
        { ...environment, CODEX_HOME: codexHome, ORCA_CODEX_HOME: undefined },
        launchDirectory
      )),
      ...codexArgsMcpServerNames(args),
      ...Object.keys(profileServers)
    ])
    // A front only the skipped host servers needed isn't this launch's: it may share a server.
    if (offered.front !== null && !tools.usesRelay) {
      pinProviderRelayFront(record.sessionId, null)
    }
    const threadConfig = basis.readOnly
      ? codexReadOnlyThreadConfig(basis.readOnly)
      : tools.servers.length > 0
        ? await import('../../../bots/bot-tools-codex').then(
            // A bot's own servers stay beside the owner's, so one may still be a url server named like the profile's.
            async ({ codexBotToolsThreadConfig, readCodexStdioToolNames }) =>
              codexBotToolsThreadConfig(
                tools,
                new Set([...(await readCodexStdioToolNames(codexHome)), ...profileStdioNames])
              )
          )
        : null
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
    return {
      launch: {
        command,
        prefixArgs,
        // A custom command may be a wrapper that depends on its folder; it never shares a server.
        ...(configuredProgram ? { customCommand: true } : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(tools.appBound ? { appBoundGrants: true as const } : {}),
        // Before the user's args: a later -c table replaces this one, so their hooks.state wins.
        args: [...prefixArgs, ...codexOrcaHooksOffArgs(codexHome), ...args, 'app-server'],
        codexHome: accountHome.path,
        launchAccount,
        resumeThreadId,
        ...(supersedeIfUnsaved ? { supersedeIfUnsaved } : {}),
        // Own settings leaves a new thread to config and a resumed thread to its saved policy.
        ...(basis.permissionMode === 'own'
          ? {}
          : { permissionPolicy: codexStructuredPermissionPolicy(basis.permissionMode ?? 'ask') }),
        ...(model ? { model } : {}),
        ...(profileConfig ? { profileConfig } : {}),
        ...(developerInstructions ? { developerInstructions } : {}),
        ...(visuals ? { visuals } : {}),
        // Refused even empty: a project linked later must then reach it as a list with paths.
        ...(linkedSkills.root
          ? {
              linkedSkillsRoot: linkedSkills.root.skillsRoot,
              linkedSkillsRefused: () =>
                basis.linkedSkillsRefused(
                  linkedSkillsSection(linkedSkills.projects, linkedSkills.projects)
                )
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
