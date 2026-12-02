import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { refuseUnmatchedWorkerSelector } from '../worker-start-selector-refusal'
import { isPeerCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { isStructuredWorkerHandle } from '../../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type {
  OrchestrationPartyIdentity as OrchestrationCallerIdentity,
  OrchestrationPartyIdentity as OrchestrationParty
} from '../../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import {
  admitChatAssignee,
  chatAssigneeOf,
  refuseChatSelfAssignment
} from '../../../chat-assignee-admission'
import { createBotLookupIndex } from '../../../../../../../../shared/bots/bot-lookup-index'
import { botRequiresProviderBinding } from '../../../../../../../../shared/bots/bot-provider-types'
import {
  createOrchestrationWorkerLineageLookup,
  isBotProviderIsolatedRecord
} from '../../../../../../../bots/bot-provider-session-binding'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerIdentities } from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

/** Before any effects, refuse coordinator self-assignment, foreign-workspace panes and terminals without agents. */
export async function assertExplicitWorkerTerminalUsable(args: {
  runtime: OrcaRuntimeService
  db?: OrchestrationDb
  terminal: string
  from: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  const { runtime, db, terminal, from, coordinator, resolvedWorktreeId } = args
  const explicitTerminal = await refuseUnmatchedWorkerSelector(
    { flag: '--terminal', value: terminal },
    () => runtime.showTerminal(terminal)
  )
  const targetPane = runtime.getTerminalPaneKey(terminal)
  const callerPane = coordinator?.paneKey ?? runtime.getTerminalPaneKey(from)
  // Structured coordinators may have no showable terminal; compare their handle/pane identity, or session address for handle-less callers.
  // A paired Orca's coordinator has no terminal here either; its address is its handle.
  let callerTerminalWorktreeId: string | null = null
  const coordinatorHandle =
    coordinator?.terminalHandle === null || isPeerCaller(coordinator)
      ? coordinator.address
      : isStructuredWorkerHandle(from)
        ? from
        : await (async () => {
            const shown = await refuseUnmatchedWorkerSelector({ flag: '--from', value: from }, () =>
              runtime.showTerminal(from)
            )
            callerTerminalWorktreeId = shown.worktreeId ?? null
            return shown.handle
          })()
  if (
    explicitTerminal.handle === coordinatorHandle ||
    (targetPane !== null && targetPane === callerPane)
  ) {
    throw new OrchestrationError(
      'terminal_is_coordinator',
      `Terminal ${terminal} is this coordinator's own terminal. Pass --terminal for a different agent pane, or omit it so worker-start creates one.`
    )
  }
  if (explicitTerminal.worktreeId !== resolvedWorktreeId) {
    throw new OrchestrationError(
      'terminal_worktree_mismatch',
      `Terminal ${terminal} does not belong to worktree ${resolvedWorktreeId}.`
    )
  }
  if (!(await runtime.isTerminalRunningAgent(terminal))) {
    throw new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent.`
    )
  }
  await assertExplicitWorkerProviderDispatchAllowed({
    runtime,
    db,
    coordinator,
    from,
    callerWorktreeId: callerTerminalWorktreeId,
    target: { kind: 'pty', terminal }
  })
}

/** `--terminal` without `--worktree` starts where that terminal or chat already is, not in the caller's workspace. */
export async function explicitWorkerWorkspace(
  runtime: Pick<OrcaRuntimeService, 'showTerminal' | 'ensureStructuredAgentSessionHost'>,
  db: OrchestrationDb,
  terminal: OrchestrationParty | '' | undefined
): Promise<string> {
  if (!terminal) {
    return 'current'
  }
  const chat = chatAssigneeOf(terminal)
  const workspaceId = chat
    ? (await admitChatAssignee(runtime, chat, db)).location.workspaceId
    : (
        await refuseUnmatchedWorkerSelector({ flag: '--terminal', value: terminal.address }, () =>
          runtime.showTerminal(terminal.address)
        )
      ).worktreeId
  return workspaceId ? `id:${workspaceId}` : 'current'
}

/** A `--terminal` party: a terminal pane, or a chat named by its Orca session ID. */
export async function assertExplicitWorkerUsable(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  terminal: OrchestrationParty
  from: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  const chat = chatAssigneeOf(args.terminal)
  await (chat
    ? assertExplicitWorkerChatUsable({ ...args, chat })
    : assertExplicitWorkerTerminalUsable({ ...args, terminal: args.terminal.address }))
}

/** The same refusals for a chat named by its Orca session ID: itself, unreachable, another worktree. */
async function assertExplicitWorkerChatUsable(args: {
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'> &
    Partial<Pick<OrcaRuntimeService, 'bots' | 'showTerminal'>>
  db: OrchestrationDb
  chat: OrcaSessionId
  from?: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  refuseChatSelfAssignment({
    sessionId: args.chat,
    coordinatorSessionId: args.coordinator?.orcaSessionId,
    remedy: 'Pass --terminal for a different agent, or omit it so worker-start creates one.'
  })
  const session = await admitChatAssignee(args.runtime, args.chat, args.db)
  if (session.location.workspaceId !== args.resolvedWorktreeId) {
    throw new OrchestrationError(
      'terminal_worktree_mismatch',
      `${formatOrcaSessionAddress(args.chat)} does not belong to worktree ${args.resolvedWorktreeId}.`
    )
  }
  await assertExplicitWorkerProviderDispatchAllowed({
    runtime: args.runtime,
    db: args.db,
    coordinator: args.coordinator,
    from: args.from,
    target: { kind: 'chat', chat: args.chat, session }
  })
}

async function assertExplicitWorkerProviderDispatchAllowed(args: {
  runtime: Partial<Pick<OrcaRuntimeService, 'bots' | 'showTerminal'>>
  db: OrchestrationDb | undefined
  coordinator: OrchestrationCallerIdentity | null
  from?: string
  callerWorktreeId?: string | null
  target:
    | {
        kind: 'chat'
        chat: OrcaSessionId
        session: Parameters<typeof isBotProviderIsolatedRecord>[0] & {
          location: { workspaceId: string }
        }
      }
    | { kind: 'pty'; terminal: string }
}): Promise<void> {
  const bots = args.runtime.bots?.list() ?? []
  const hasProviderBot = bots.some((bot) => botRequiresProviderBinding(bot.execution))
  const store = getStructuredAgentSessionHost()?.deps.store
  const coordinatorSessionId =
    args.coordinator?.orcaSessionId ??
    (args.from && isStructuredWorkerHandle(args.from)
      ? (structuredWorkerIdentities.get(args.from)?.sessionId ?? null)
      : null)
  const coordinatorRecord = coordinatorSessionId
    ? store?.getConversation(coordinatorSessionId)
    : undefined
  const coordinatorPreviouslyIsolated = coordinatorRecord
    ? isBotProviderIsolatedRecord(coordinatorRecord)
    : false
  if (!hasProviderBot && !coordinatorPreviouslyIsolated) {
    return
  }

  const targetLabel =
    args.target.kind === 'chat'
      ? `session ${formatOrcaSessionAddress(args.target.chat)}`
      : `terminal ${args.target.terminal}`
  const refuse = (message: string): never => {
    throw new OrchestrationError('agent_unconfigured', message)
  }
  const formatSessionLabel = (id: string): string =>
    isOrcaSessionId(id) ? formatOrcaSessionAddress(id) : id
  const lookup = createBotLookupIndex(() => bots)
  const getWorkspaceId = (id: string): string | null =>
    store?.getConversation(id)?.location.workspaceId ?? null

  const enforceForBot = (bot: (typeof bots)[number]): void => {
    if (!botRequiresProviderBinding(bot.execution)) {
      return
    }
    if (args.target.kind === 'pty') {
      throw new OrchestrationError(
        'agent_unconfigured',
        `Cannot dispatch work from provider-isolated bot "${bot.name}" to pre-existing host-authenticated terminal ${args.target.terminal}. Omit --terminal to create a dedicated isolated worker session.`
      )
    }
    const targetBot = lookup.byHome(args.target.session.location.workspaceId)
    const sameBotHome = targetBot?.id === bot.id
    if (!sameBotHome && !isBotProviderIsolatedRecord(args.target.session)) {
      throw new OrchestrationError(
        'agent_unconfigured',
        `Cannot dispatch work from provider-isolated bot "${bot.name}" to pre-existing host-authenticated session ${formatOrcaSessionAddress(args.target.chat)}. Omit --terminal to create a dedicated isolated worker session.`
      )
    }
  }

  if (coordinatorSessionId) {
    const coordinatorLabel = formatSessionLabel(coordinatorSessionId)
    const coordinatorWorkspaceId =
      getWorkspaceId(coordinatorSessionId) ?? args.callerWorktreeId ?? null
    let coordinatorBot =
      (coordinatorWorkspaceId ? lookup.byHome(coordinatorWorkspaceId) : null) ??
      bots.find((entry) => entry.chatSessionId === coordinatorSessionId) ??
      null
    if (!coordinatorBot) {
      const lineage = createOrchestrationWorkerLineageLookup({
        getOrchestrationDb: () => args.db ?? null,
        getSessionWorkspaceId: getWorkspaceId
      }).resolveWorkerLineage(coordinatorSessionId)
      if (lineage.status === 'unresolved') {
        refuse(
          `Cannot verify provider isolation lineage for coordinator session ${coordinatorLabel} (${lineage.reason}); refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
        )
      }
      if (lineage.status === 'resolved') {
        const rootWorkspace = getWorkspaceId(lineage.creatorSessionId)
        coordinatorBot =
          (rootWorkspace ? lookup.byHome(rootWorkspace) : null) ??
          bots.find((entry) => entry.chatSessionId === lineage.creatorSessionId) ??
          null
        if (!coordinatorBot && !rootWorkspace) {
          refuse(
            `Cannot verify provider isolation for coordinator session ${coordinatorLabel} because initiating session "${lineage.creatorSessionId}" could not be resolved; refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
          )
        }
      }
    }
    if (coordinatorBot) {
      enforceForBot(coordinatorBot)
      return
    }
    if (coordinatorPreviouslyIsolated) {
      refuse(
        `Coordinator session ${coordinatorLabel} is provider-isolated, but its Bot binding could not be resolved; refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
      )
    }
    if (!coordinatorWorkspaceId) {
      refuse(
        `Cannot verify workspace for coordinator session ${coordinatorLabel} while provider-isolated bots exist; refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
      )
    }
    return
  }

  if (isPeerCaller(args.coordinator)) {
    return
  }
  if (args.from && isStructuredWorkerHandle(args.from)) {
    refuse(
      `Cannot verify provider isolation for structured worker caller ${args.from}; refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
    )
  }
  let callerWorktreeId = args.callerWorktreeId ?? null
  if (!callerWorktreeId && args.from && args.runtime.showTerminal) {
    try {
      callerWorktreeId = (await args.runtime.showTerminal(args.from)).worktreeId ?? null
    } catch {
      callerWorktreeId = null
    }
  }
  if (!callerWorktreeId) {
    refuse(
      `Cannot verify coordinator workspace while provider-isolated bots exist; refusing to dispatch to pre-existing ${targetLabel}. Omit --terminal to create a dedicated isolated worker session.`
    )
  }
  const callerBot = lookup.byHome(callerWorktreeId)
  if (callerBot) {
    enforceForBot(callerBot)
  }
}
