import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentChatPermissionModeCopy } from '../../../../shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import { autoPermissionAppArmorHint } from '../../../acp/launch/auto-permission-apparmor-hint'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'

type AutoVersionFallback = StructuredAgentSessionHostDeps['autoVersionFallback']

type AutoFallbackReason =
  | { kind: 'omitted' }
  | { kind: 'versionGate'; installedVersion: string; minimumVersion: string }

const fellBackToAsk = new WeakSet<StructuredAgentSessionHostSession>()

/** This process lowered the open conversation's refused first-start Auto to Ask. */
export function firstStartFellBackToAsk(
  session: StructuredAgentSessionHostSession | null
): boolean {
  return session !== null && fellBackToAsk.has(session)
}

async function autoFallbackNoticeText(agent: string, reason: AutoFallbackReason): Promise<string> {
  const name = tuiAgentDisplayName(agent) ?? agent
  const autoLabel = agentChatPermissionModeCopy(agent, 'auto').label
  const askLabel = agentChatPermissionModeCopy(agent, 'ask').label
  if (reason.kind === 'versionGate') {
    return `${name} ${reason.installedVersion} needs ${reason.minimumVersion} or newer for ${autoLabel}, so this chat uses ${askLabel}.`
  }
  const text = `${name} doesn't offer ${autoLabel} on this computer or account, so this chat uses ${askLabel}.`
  const hint = await autoPermissionAppArmorHint(agent)
  return hint ? `${text} ${hint}` : text
}

export async function recordPermissionFallbackNotice(
  session: StructuredAgentSessionHostSession | undefined,
  text: string,
  clientMessageId: string,
  fence: number,
  logger: StructuredAgentSessionHostDeps['logger'],
  sessionId: string,
  receipt?: JournalOperationReceipt
): Promise<boolean> {
  if (!session) {
    return false
  }
  try {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId },
      {
        kind: 'status',
        text,
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      receipt
    )
    return true
  } catch (error) {
    logger.warn('recording the permission fallback notice failed', {
      scope: 'agent-start',
      sessionId,
      error
    })
    return false
  }
}

/** The session omits Auto, or the CLI meets its launch floor and predates only Auto's version gate. */
function refusalAutoFallbackReason(
  refusal: Pick<AgentSessionWireRefusal, 'code' | 'details'> | undefined,
  autoVersionFallback: AutoVersionFallback,
  sessionId: string
): AutoFallbackReason | null {
  if (refusal?.code !== 'agent_session_operation_invalid') {
    return null
  }
  const details = refusal.details
  if (details?.reason === 'autoPermissionUnavailable') {
    return { kind: 'omitted' }
  }
  const installation = details?.reason === 'attachFailed' ? details.agentInstallation : undefined
  if (
    installation !== undefined &&
    autoVersionFallback?.(
      installation.agent,
      installation.installedVersion,
      installation.minimumVersion,
      sessionId
    ) === true
  ) {
    return {
      kind: 'versionGate',
      installedVersion: installation.installedVersion,
      minimumVersion: installation.minimumVersion
    }
  }
  return null
}

/** A pre-spawn CLI check refuses the acquisition; agy's handshake fails the opened child. */
function outcomeAutoFallbackReason(
  result: StructuredAgentSessionResumeOutcome,
  autoVersionFallback: AutoVersionFallback,
  sessionId: string
): AutoFallbackReason | null {
  if (result.ok || result.aborted || result.expired) {
    return null
  }
  return (
    refusalAutoFallbackReason(result.refusal, autoVersionFallback, sessionId) ??
    (result.failure?.kind === 'autoPermissionUnavailable' ? { kind: 'omitted' } : null) ??
    refusalAutoFallbackReason(result.failure?.refusal, autoVersionFallback, sessionId)
  )
}

/** Once the chat has started, been cleared or switched agents, its mode may be a person's pick. */
function firstStartInAuto(
  record: AgentSessionRecord | null | undefined
): record is AgentSessionRecord {
  return (
    record?.permissionMode === 'auto' &&
    record.providerHandleChain.length === 0 &&
    record.providerContextBoundary === undefined &&
    record.providerSwitchedAtFence === undefined
  )
}

/** Whether a chat's first start in Auto may fall back to Ask if the agent omits Auto. */
export function canFirstStartAutoFallBack(
  deps: Pick<StructuredAgentSessionHostDeps, 'store'>,
  sessionId: string
): boolean {
  return firstStartInAuto(deps.store.getRecord(sessionId))
}

/** Persists Ask before recording the started handle so a failed write never strands Auto. */
export async function lowerFirstStartAutoToAsk(
  context: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
    now: () => number
  },
  sessionId: string,
  fence: number
): Promise<'committed' | 'superseded' | 'failed'> {
  const record = context.deps.store.getRecord(sessionId)
  if (!firstStartInAuto(record)) {
    return 'superseded'
  }
  try {
    await context.deps.store.replaceSessionOptions({
      sessionId,
      fence,
      permissionMode: 'ask',
      now: context.now()
    })
  } catch (error) {
    context.deps.logger.warn('lowering first-start Auto to Ask after handshake fallback failed', {
      scope: 'agent-start',
      sessionId,
      error
    })
    return 'failed'
  }
  return 'committed'
}

/** Marks the session as fallen back and records its warning row after the start commits. */
export async function recordHandshakeAutoFallback(
  context: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
    sessions: Map<string, StructuredAgentSessionHostSession>
  },
  sessionId: string,
  fence: number,
  key: string
): Promise<void> {
  const record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (!record) {
    return
  }
  if (session) {
    fellBackToAsk.add(session)
  }
  context.deps.logger.warn('the first start in Auto was not offered; this chat uses Ask', {
    scope: 'agent-start',
    sessionId,
    agent: record.provider
  })
  await recordPermissionFallbackNotice(
    session,
    await autoFallbackNoticeText(record.provider, { kind: 'omitted' }),
    `auto-permission-fallback:${key}`,
    fence,
    context.deps.logger,
    sessionId
  )
}

/** Refused Auto on a chat's first start becomes Ask, which the next attempt launches. */
export async function fallBackFromRefusedAuto(
  context: Pick<StructuredAgentSessionAttachContext, 'deps' | 'now' | 'publishStatus' | 'sessions'>,
  sessionId: string,
  result: StructuredAgentSessionResumeOutcome,
  lock: Pick<StructuredAgentSessionAttachLock, 'commit'>,
  opened: StructuredAgentSessionProviderChildIdentity | null
): Promise<boolean> {
  const reason = outcomeAutoFallbackReason(result, context.deps.autoVersionFallback, sessionId)
  if (reason === null || !canFirstStartAutoFallBack(context.deps, sessionId)) {
    return false
  }
  return lock.commit(async () => {
    const record = context.deps.store.getRecord(sessionId)
    const session = context.sessions.get(sessionId)
    if (
      !firstStartInAuto(record) ||
      (opened !== null && !providerChildExitProven(session, opened))
    ) {
      return false
    }
    try {
      await context.deps.store.replaceSessionOptions({
        sessionId,
        fence: record.lease.runtimeFence,
        permissionMode: 'ask',
        now: context.now()
      })
    } catch (error) {
      context.deps.logger.warn('starting in Ask after a refused Auto failed', {
        scope: 'agent-start',
        sessionId,
        error
      })
      return false
    }
    if (session) {
      fellBackToAsk.add(session)
    }
    context.deps.logger.warn('the first start in Auto was refused; it starts again in Ask', {
      scope: 'agent-start',
      sessionId,
      agent: record.provider
    })
    await recordPermissionFallbackNotice(
      session,
      await autoFallbackNoticeText(record.provider, reason),
      `auto-permission-fallback:${opened?.generation ?? `fence:${record.lease.runtimeFence}`}`,
      record.lease.runtimeFence,
      context.deps.logger,
      sessionId
    )
    context.publishStatus(sessionId)
    return true
  })
}
