import { STRUCTURED_AGENT_SESSION_START_WAIT_MS as startWait } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS } from '../../../../shared/agent-session/lifecycle/resume/agent-session-restart-continue-timeout'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { deriveAccountQuotaDemand } from '../../../../shared/agent-accounts/next-account-in-order'
import * as tabs from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import * as prompts from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-queue'
import {
  moving,
  owesOutsideAnswer
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import { hostCanStartRecord } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { chatMoveAssignment } from '../../orchestration/workers/turn-stops/chat-worker-move'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import { pendingAccountMove, provenAccountId } from '../records/agent-session-account-move'
import { selectedAccountRoom } from './switch-target-hold'
import { chatMoveFailure } from './manual-switch-progress'
import type { Batch, Pick } from './manual-switch-selection'

const SEND_WAIT_MS = 30_000

export async function discoverChats(pick: Pick, batch: Batch, counted?: Map<string, string>) {
  const { runtime, host, provider, current, accountId, signal } = pick
  if (!host || (provider === 'codex' && !runtime.getAutomaticSwitchRuntime().canNameCodex())) {
    return
  }
  const { rows } = batch
  const { store } = host.deps
  const canonical = createChatOrcaSessionIdResolver()
  const ids =
    counted?.keys() ??
    new Map(tabs.openUsageLimitChats(store).map((id) => [canonical(id), id])).values()
  const owner = (id: string) => chatMoveAssignment(runtime.parts.orchestration.openedDb, id)
  const keyFor = (id: string) => {
    const record = store.getRecord(id)
    const source = record && provenAccountId(record)
    if (
      !record ||
      source === undefined ||
      record.provider !== provider ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      record.location.wslDistro !== null ||
      !isOwnerFiled(record.location.workspaceId) ||
      !record.providerHandleChain.at(-1)?.handle.nativeId ||
      !hostCanStartRecord(host.deps, record) ||
      record.conversationCommand ||
      host.deps.ephemeralSession?.(id)
    ) {
      return
    }
    const pending = pendingAccountMove(record)
    const from = pending && pick.hasAccount(pending.accountId) ? pending.accountId : source
    if (from === accountId) {
      return
    }
    const worker = owner(id)
    return worker !== false && JSON.stringify([id, record.location.workspaceId, from, worker])
  }
  const selected = host.usageLimitContinue.selected
  const preview = selected.preview(provider)
  let room: ReturnType<typeof quotaCheck> | undefined
  let sendWait = SEND_WAIT_MS
  /** Stopped at their limit when asked, though their agent's process still runs. */
  const atLimit = new Set<string>()
  /** Finishing an answer first, so the move interrupts nothing. */
  const owing = new Set<string>()
  const assignment = (id: string) => [owner(id)]
  const movableSession = (id: string) => {
    const record = store.getRecord(id)
    const session = host.moveSession(id)
    const writer = session?.child
    if (
      !record ||
      moving.has(session?.journal ?? record) ||
      session?.restartResume ||
      session?.restartSelection ||
      session?.switchCommand ||
      (writer
        ? writer.close ||
          writer.outcomeLost ||
          writer.phase !== 'ready' ||
          writer.fence !== record.lease.runtimeFence
        : record.lease.claimStatus !== 'released' || record.lease.ownerProcess)
    ) {
      return
    }
    return { record, session, writer }
  }
  const inspect = async (id: string, listed?: string) => {
    const open = () => pick.running() && tabs.isUsageLimitChatOpen(store, id)
    const key = open() && (listed ?? keyFor(id))
    if (!key || (counted && counted.get(id) !== key)) {
      return
    }
    const busy = host.reads.agentStarting(id) || host.reads.startWindingDown(id)
    const wait = async () => {
      if (busy) {
        await withTimeoutResult(host.reads.startAttemptsEnded(id), startWait)
      }
      signal.throwIfAborted()
      const submissions = (await host.moveSession(id)?.journal.reads.pendingSubmissions()) ?? []
      await Promise.all(
        submissions.map(({ clientMessageId }) =>
          host.waitForSendSettlement(id, clientMessageId, { signal, until: 'dispatched' })
        )
      )
    }
    const waiting = { key, live: true, wait }
    if (busy) {
      return waiting
    }
    const reserved = new Set<string>()
    const switchedAt = Date.now()
    const [cut] = await preview.list(provider, switchedAt, current, assignment, {
      ids: [id],
      reserved,
      auto: pick.auto
    })
    if (reserved.size) {
      const usable = cut?.eligible && (await (room ??= quotaCheck(pick)))
      if (usable && usable(cut.source, cut.model) && keyFor(id) === key) {
        const cutIds = new Set([cut.cutId])
        atLimit.add(id)
        return {
          key,
          live: false,
          run: async () => {
            const selection = { provider, switchedAt, current, assignment, usable, cutIds }
            const accepted = selected.continueOne(id, selection)
            const sent = await withTimeoutResult(accepted, sendWait)
            // Once the restarts are full, the rest are queued without each waiting as long.
            sendWait = sent.ok ? SEND_WAIT_MS : 1000
            return !sent.ok ? 'unconfirmed' : sent.value ? undefined : 'changed'
          }
        }
      }
      return
    }
    const movable = movableSession(id)
    if (!movable) {
      return
    }
    const { record, session, writer } = movable
    const owes = !!writer && (await owesOutsideAnswer(store, id))
    if (owes) {
      owing.add(id)
    }
    const work = session && (await host.currentWork(id))
    const active = work?.activeTurn()
    const userItemId = active && readAgentJournalTurn(active.item.body)?.userItemId
    if (
      !owes &&
      ((session && !work) || (active && (!userItemId || !writer)) || !!work?.working() !== !!active)
    ) {
      return waiting
    }
    const turn =
      active && userItemId && work
        ? {
            itemId: active.item.itemId,
            turnId: active.turnId,
            userItemId,
            ...prompts.movePrompts(work)
          }
        : undefined
    const queue = session && (await prompts.captureMoveQueue(session.journal))
    if (!owes && queue && (queue.pending || queue.floor || queue.pauses.length)) {
      return queue.pending ? waiting : undefined
    }
    return {
      key,
      live: !!writer && !owes,
      run: async () => {
        if (!open() || keyFor(id) !== key || host.moveSession(id) !== session) {
          return 'changed'
        }
        const result = await host.moveAccount({
          record,
          child: writer ?? undefined,
          turn,
          queue,
          accountId,
          deadline: Date.now() + AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS,
          signal: host.moveSignal(),
          current: open,
          operationId: createStructuredAgentSessionOperationId(randomUUID),
          beginChatWorkerMove: runtime.beginChatWorkerMove,
          hasActiveWorkerDispatch:
            host.deps.hasActiveWorkerDispatch ?? (() => !!runtime.parts.orchestration.openedDb),
          facts: {
            provider,
            selectedId: accountId,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            autoSwitch: pick.auto,
            hostCredentials: true,
            availability: new Map([[accountId, 'available']])
          }
        })
        return chatMoveFailure(result)
      }
    }
  }
  for (const id of ids) {
    const listed = counted ? undefined : keyFor(id)
    if (counted || listed) {
      rows.set(id, () => inspect(id, listed || undefined))
    }
  }
  if (rows.size) {
    const prepared = await withTimeoutResult(
      selected.prepare(counted ? [] : [...rows.keys()]),
      30_000
    )
    if (!prepared.ok) {
      throw new Error('Cannot verify chat limits')
    }
  }
  batch.stayed = (id) => tabs.isUsageLimitChatOpen(store, id) && !!keyFor(id)
  batch.running = (keys) =>
    host.startingSessionIds().some((id) => keys.has(id)) ||
    [...keys.keys()].some(
      (id) =>
        host.reads.agentRunning(id) &&
        !owing.has(id) &&
        !(atLimit.has(id) && !host.publishedWork(id)?.working)
    )
}

export async function quotaCheck(pick: Pick) {
  const { runtime, provider, accountId, current, adapter } = pick
  const service = runtime.getUsageRateLimits()
  if (!service || !current()) {
    return
  }
  const room = await selectedAccountRoom(service, pick, current, adapter?.targetHold)
  return (source: string | null, model?: string, group?: string) => {
    const demand = deriveAccountQuotaDemand({ provider, model, group })
    const now = Date.now()
    return (
      source !== accountId &&
      pick.running() &&
      adapter?.targetHold?.(accountId, demand, now) === undefined &&
      room(demand, now)
    )
  }
}
