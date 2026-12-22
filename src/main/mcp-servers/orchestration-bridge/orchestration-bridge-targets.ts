// Which bots, messages and threads one chat may touch.
import { z } from 'zod'
import type { Bot } from '../../../shared/bot-types'
import { parseOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { getRemoteOwnedQuestion } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import {
  allowingRule,
  realPathOf,
  type OrchestrationBridgePolicy
} from './orchestration-bridge-policy'
import { BridgeRefusal } from './orchestration-bridge-schemas'

export type BridgeTarget = { bot: Bot; ruleId: string }

export class OrchestrationBridgeTargets {
  constructor(
    private readonly deps: {
      runtime: OrcaRuntimeService
      policy: () => OrchestrationBridgePolicy
      workspacesRoot: () => string
    }
  ) {}

  ruleFor(grant: OrchestrationBridgeGrant, botName: string): string | null {
    if (realPathOf(grant.workspacePath) !== grant.workspacePath) {
      return null
    }
    return allowingRule(
      this.deps.policy(),
      { workspacePath: grant.workspacePath, workspacesRoot: this.deps.workspacesRoot() },
      botName
    )
  }

  /** A bot that doesn't exist and one that isn't allowed read the same. */
  allowedBot(grant: OrchestrationBridgeGrant, bot: Bot | null): BridgeTarget {
    const ruleId = bot && this.deps.runtime.bots.enabled() ? this.ruleFor(grant, bot.name) : null
    if (!bot || ruleId === null) {
      throw new BridgeRefusal('not_allowed', 'This workspace may not message that bot.')
    }
    return { bot, ruleId }
  }

  /** The runtime lets any chat reply to plain mail, so ownership is checked here. */
  replyTarget(grant: OrchestrationBridgeGrant, messageId: string): BridgeTarget {
    const db = this.deps.runtime.getOrchestrationDb()
    const original = db.getMessageById(messageId)
    const sender = parseOrcaSessionAddress(original?.from_handle)
    if (
      !original ||
      !sender ||
      !isMailboxOf(grant, original.to_handle) ||
      db.getPeerMailMessage(original.id)
    ) {
      throw unavailableMessage()
    }
    const bot = botOfSession(this.deps.runtime.bots, sender)
    if (!bot) {
      throw unavailableMessage()
    }
    return this.allowedBot(grant, bot)
  }

  /** A thread a paired computer owns is never this chat's: its mail is sent from there. */
  isInThread(grant: OrchestrationBridgeGrant, threadId: string): boolean {
    const db = this.deps.runtime.getOrchestrationDb()
    if (getRemoteOwnedQuestion(db, threadId)) {
      return false
    }
    const rows = db.db
      .prepare('SELECT from_handle, to_handle FROM messages WHERE id = ? OR thread_id = ?')
      .all(threadId, threadId)
    return z
      .array(z.object({ from_handle: z.string(), to_handle: z.string() }))
      .parse(rows)
      .some((row) => isMailboxOf(grant, row.from_handle) || isMailboxOf(grant, row.to_handle))
  }
}

export const unavailableMessage = (): BridgeRefusal =>
  new BridgeRefusal('message_not_available', 'This chat has no such message.')

/** Mail is addressed to the /clear root, which a cleared chat's own id no longer is. */
function isMailboxOf(grant: OrchestrationBridgeGrant, handle: string): boolean {
  const own = parseOrcaSessionAddress(`orca_session_id:${grant.sessionId}`)
  const named = parseOrcaSessionAddress(handle)
  return (
    own !== null && named !== null && canonicalOrcaSessionId(named) === canonicalOrcaSessionId(own)
  )
}
