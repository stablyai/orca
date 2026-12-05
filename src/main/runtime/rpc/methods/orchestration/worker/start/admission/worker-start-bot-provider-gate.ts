import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  isPeerCaller,
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { structuredWorkerIdentities } from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { createBotLookupIndex } from '../../../../../../../../shared/bots/bot-lookup-index'
import {
  botRequiresProviderBinding,
  normalizeBotExecutionConfig
} from '../../../../../../../../shared/bots/bot-provider-types'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { isStructuredWorkerHandle } from '../../../../../../../../shared/orchestration/workers/structured-worker-handle'
import {
  createOrchestrationWorkerLineageLookup,
  isBotProviderIsolatedRecord,
  type SessionRecordForProvider
} from '../../../../../../../bots/bot-provider-session-binding'
import { resolveOrchestrationCaller } from '../../../runs/run-scope'
import type { OrchestrationCompatibilityEvidence } from '../../../../../../../../shared/orchestration/orchestration-compatibility-evidence'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export const PROVIDER_BOT_WORKER_DISPATCH_REFUSAL = 'Provider Bot 首版不支持派发 Worker'

function createBotProviderRefusal(detail: string): OrchestrationError {
  return new OrchestrationError(
    'agent_unconfigured',
    `${PROVIDER_BOT_WORKER_DISPATCH_REFUSAL}（${detail}）。请改为在 Bot 自身会话中完成任务，或将 Bot 切回 host_default 模式。`,
    { effectsApplied: false }
  )
}

export function assertWorkerStartTargetWorkspaceAllowed(
  runtime: Partial<Pick<OrcaRuntimeService, 'bots'>>,
  targetWorktreeId: string | null | undefined
): void {
  if (!targetWorktreeId) {
    return
  }
  const bots = runtime.bots?.list() ?? []
  const targetHomeBot = createBotLookupIndex(() => bots).byHome(targetWorktreeId)
  if (!targetHomeBot) {
    return
  }
  const execution = normalizeBotExecutionConfig(targetHomeBot.execution)
  if (botRequiresProviderBinding(execution)) {
    throw createBotProviderRefusal(
      `目标工作区属于 Provider Bot "${targetHomeBot.name}"（${execution.authMode}），不能作为 Worker 落点工作区`
    )
  }
}

/** Opens OrchestrationDb, resolves coordinator identity, and enforces the Phase 1 Bot provider worker-start gate before any side effects. */
export async function resolveWorkerStartWithBotProviderGate(args: {
  runtime: OrcaRuntimeService
  from: string
  terminal?: string
  worktree?: string
  on?: string
  callerEvidence?: OrchestrationCompatibilityEvidence
  callerSession?: OrchestrationEntryCaller
}): Promise<{ db: OrchestrationDb; coordinator: OrchestrationCallerIdentity | null }> {
  let db: OrchestrationDb | null = null
  let dbError: unknown
  try {
    db = args.runtime.getOrchestrationDb()
  } catch (error) {
    dbError = error
  }
  const coordinator = db
    ? resolveOrchestrationCaller(args.runtime, {
        callerTerminalHandle: args.from,
        callerEvidence: args.callerEvidence,
        callerSession: args.callerSession
      })
    : (args.callerSession ?? null)
  await assertWorkerStartAllowedForBotProvider({
    runtime: args.runtime,
    db,
    ...(dbError !== undefined ? { dbError } : {}),
    coordinator,
    callerSession: args.callerSession,
    from: args.from,
    terminal: args.terminal,
    worktree: args.worktree,
    on: args.on
  })
  if (dbError !== undefined || !db) {
    throw dbError ?? new Error('Orchestration database is unavailable.')
  }
  return { db, coordinator }
}

type TargetSessionForGate = SessionRecordForProvider & {
  location: { workspaceId: string }
}

/** Single fail-closed dispatch gate: refuses all worker-start variants for provider Bots, unresolved lineage, or provider Bot targets. */
export async function assertWorkerStartAllowedForBotProvider(args: {
  runtime: Partial<
    Pick<
      OrcaRuntimeService,
      'bots' | 'getOrchestrationDb' | 'showTerminal' | 'showManagedTerminalWorkspace'
    >
  >
  db?: OrchestrationDb | null
  dbError?: unknown
  coordinator: OrchestrationCallerIdentity | null
  callerSession?: OrchestrationEntryCaller
  from?: string
  callerWorktreeId?: string | null
  terminal?: string
  worktree?: string
  targetWorktreeId?: string | null
  on?: string
  targetSession?: TargetSessionForGate
}): Promise<void> {
  const bots = args.runtime.bots?.list() ?? []
  const hasProviderBot = bots.some((bot) =>
    botRequiresProviderBinding(normalizeBotExecutionConfig(bot.execution))
  )
  const store = getStructuredAgentSessionHost()?.deps.store
  const sessionCaller = sessionCallerOf(args.callerSession)
  const coordinatorSessionId =
    sessionCaller?.orcaSessionId ??
    args.coordinator?.orcaSessionId ??
    (args.from ? parseOrcaSessionAddress(args.from) : null) ??
    (args.from && isStructuredWorkerHandle(args.from)
      ? (structuredWorkerIdentities.get(args.from)?.sessionId ?? null)
      : null)
  const coordinatorRecord = coordinatorSessionId
    ? store?.getConversation(coordinatorSessionId)
    : undefined
  const coordinatorPreviouslyIsolated = coordinatorRecord
    ? isBotProviderIsolatedRecord(coordinatorRecord)
    : false

  const targetSessionId = args.terminal ? parseOrcaSessionAddress(args.terminal) : null
  const targetRecord: TargetSessionForGate | undefined =
    args.targetSession ??
    (targetSessionId ? (store?.getConversation(targetSessionId) ?? undefined) : undefined)
  const targetPreviouslyIsolated = targetRecord ? isBotProviderIsolatedRecord(targetRecord) : false

  if (!hasProviderBot && !coordinatorPreviouslyIsolated && !targetPreviouslyIsolated) {
    return
  }

  const refuse = (detail: string): never => {
    throw createBotProviderRefusal(detail)
  }

  const lookup = createBotLookupIndex(() => bots)
  const getWorkspaceId = (id: string): string | null =>
    store?.getConversation(id)?.location.workspaceId ?? null
  const formatSessionLabel = (id: string): string =>
    isOrcaSessionId(id) ? formatOrcaSessionAddress(id) : id

  if (targetRecord) {
    const targetBot =
      lookup.byHome(targetRecord.location.workspaceId) ??
      bots.find((entry) => entry.chatSessionId === targetRecord.sessionId) ??
      null
    if (
      (targetBot && botRequiresProviderBinding(normalizeBotExecutionConfig(targetBot.execution))) ||
      targetPreviouslyIsolated
    ) {
      refuse(
        `目标会话 ${formatSessionLabel(targetRecord.sessionId)} 属于 Provider Bot，不能被复用为 Worker 终端或 chat`
      )
    }
  }

  // Enforce landing-workspace isolation for both local and paired-peer callers before peer bypass.
  if (!args.on) {
    const candidateWorkspaceIds: string[] = []
    if (args.targetWorktreeId) {
      candidateWorkspaceIds.push(args.targetWorktreeId)
    }
    if (
      args.worktree &&
      args.worktree !== 'current' &&
      args.worktree !== 'new-child' &&
      args.worktree !== 'new-top-level'
    ) {
      const strippedKey = args.worktree.startsWith('id:') ? args.worktree.slice(3) : args.worktree
      candidateWorkspaceIds.push(strippedKey)
      if (!lookup.byHome(strippedKey) && args.runtime.showManagedTerminalWorkspace) {
        try {
          const resolvedTarget = await args.runtime.showManagedTerminalWorkspace(args.worktree)
          if (resolvedTarget?.id) {
            candidateWorkspaceIds.push(resolvedTarget.id)
          }
        } catch {
          // Selector resolution errors surface through normal placement validation; post-placement check also runs before dispatch.
        }
      }
    }
    if (!targetRecord && args.terminal && args.runtime.showTerminal) {
      try {
        const shownTarget = await args.runtime.showTerminal(args.terminal)
        if (shownTarget?.worktreeId) {
          candidateWorkspaceIds.push(shownTarget.worktreeId)
        }
      } catch {
        // Explicit terminal validation handles missing/invalid handles.
      }
    }
    for (const workspaceId of candidateWorkspaceIds) {
      assertWorkerStartTargetWorkspaceAllowed(args.runtime, workspaceId)
    }
  }

  if (isPeerCaller(args.coordinator) || args.callerSession?.kind === 'peer') {
    return
  }

  if (coordinatorSessionId) {
    const coordinatorLabel = formatSessionLabel(coordinatorSessionId)
    const coordinatorWorkspaceId =
      sessionCaller?.workspaceId ??
      getWorkspaceId(coordinatorSessionId) ??
      args.callerWorktreeId ??
      null
    const coordinatorBot =
      (coordinatorWorkspaceId ? lookup.byHome(coordinatorWorkspaceId) : null) ??
      bots.find((entry) => entry.chatSessionId === coordinatorSessionId) ??
      null
    if (coordinatorBot) {
      const execution = normalizeBotExecutionConfig(coordinatorBot.execution)
      if (botRequiresProviderBinding(execution)) {
        refuse(`Bot "${coordinatorBot.name}" 当前处于 ${execution.authMode} 模式`)
      }
      if (coordinatorPreviouslyIsolated) {
        refuse(`发起会话 ${coordinatorLabel} 曾绑定隔离 Provider 配置`)
      }
    }
    if (!coordinatorBot && coordinatorPreviouslyIsolated) {
      refuse(`发起会话 ${coordinatorLabel} 曾绑定隔离 Provider 配置，但无法确认所属 Bot`)
    }
    const lineage = createOrchestrationWorkerLineageLookup({
      getOrchestrationDb: () => {
        if (args.dbError !== undefined) {
          throw args.dbError
        }
        return args.db !== undefined ? args.db : (args.runtime.getOrchestrationDb?.() ?? null)
      },
      getSessionWorkspaceId: getWorkspaceId
    }).resolveWorkerLineage(coordinatorSessionId)
    if (lineage.status === 'unresolved') {
      refuse(`无法验证发起会话 ${coordinatorLabel} 的血缘：${lineage.reason}`)
    }
    if (lineage.status === 'resolved') {
      const rootRecord = store?.getConversation(lineage.creatorSessionId)
      const rootWorkspace = rootRecord?.location.workspaceId ?? null
      const rootBot =
        (rootWorkspace ? lookup.byHome(rootWorkspace) : null) ??
        bots.find((entry) => entry.chatSessionId === lineage.creatorSessionId) ??
        null
      if (rootBot) {
        const execution = normalizeBotExecutionConfig(rootBot.execution)
        if (botRequiresProviderBinding(execution)) {
          refuse(`发起链路源自 Provider Bot "${rootBot.name}"（${execution.authMode}）`)
        }
      }
      if (rootRecord && isBotProviderIsolatedRecord(rootRecord)) {
        refuse(`发起链路源自隔离 Provider 会话 ${formatSessionLabel(lineage.creatorSessionId)}`)
      }
      if (!rootBot && !rootWorkspace) {
        refuse(`无法解析发起会话 "${lineage.creatorSessionId}" 的归属工作区`)
      }
    }
    if (!coordinatorBot && !coordinatorWorkspaceId) {
      refuse(`无法确认发起会话 ${coordinatorLabel} 的归属工作区`)
    }
    return
  }

  if (args.from && isStructuredWorkerHandle(args.from)) {
    refuse(`无法验证结构化 Worker 发起者 "${args.from}" 的会话血缘`)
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
    refuse('无法确认发起终端的归属工作区')
  }
  const callerBot = lookup.byHome(callerWorktreeId)
  if (callerBot) {
    const execution = normalizeBotExecutionConfig(callerBot.execution)
    if (botRequiresProviderBinding(execution)) {
      refuse(`Bot "${callerBot.name}" 当前处于 ${execution.authMode} 模式`)
    }
  }
}
