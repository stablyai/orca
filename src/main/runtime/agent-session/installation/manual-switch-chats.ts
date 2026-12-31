import { STRUCTURED_AGENT_SESSION_START_WAIT_MS as startWait } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS } from '#shared/agent-session/lifecycle/resume/agent-session-restart-continue-timeout'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { deriveAccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import * as tabs from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import * as prompts from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-queue'
import { moving } from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import { hostCanStartRecord } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { chatMoveAssignment } from '../../orchestration/workers/turn-stops/chat-worker-move'
import { isOwnerFiled } from '../../terminal/records/pty-audience'
import {
  chatAccountId,
  commitAccountMove,
  pendingAccountMove
} from '../records/agent-session-account-move'
import { selectedAccountRoom } from './switch-target-hold'
import { chatMoveFailure } from './manual-switch-progress'
import type { Batch, Pick } from './manual-switch-selection'

const SEND_WAIT_MS = 30_000

export async function discoverChats(pick: Pick, batch: Batch, counted?: Map<string, string>) {
  const { runtime, host, provider, current, accountId, signal } = pick
  if (
    !host ||
    (provider === 'codex' && !runtime.parts.usageLimits.getAutomaticSwitchRuntime().canNameCodex())
  ) {
    return
  }
  const { rows } = batch
  const { store } = host.deps
  const canonical = createChatOrcaSessionIdResolver()
  const ids =
    (batch.pressed ? [batch.pressed] : counted?.keys()) ??
    new Map(tabs.openUsageLimitChats(store).map((id) => [canonical(id), id])).values()
  const owner = (id: string) => chatMoveAssignment(runtime.parts.orchestration.openedDb, id)
  const keyFor = (id: string) => {
    const record = store.getRecord(id)
    const from = record && chatAccountId(record)
    if (
      !record ||
      from === undefined ||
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
    if (from === accountId && !(batch.pressed && pendingAccountMove(record))) {
      return
    }
    const worker = owner(id)
    return worker !== false && JSON.stringify([id, record.location.workspaceId, from, worker])
  }
  const selected = host.usageLimitContinue.selected
  const preview = selected.preview(provider)
  let room: ReturnType<typeof quotaCheck> | undefined
  let sendWait = SEND_WAIT_MS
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
  type Work = Parameters<typeof prompts.movePrompts>[0]
  const moveTurn = (id: string, work: Work, active: ReturnType<Work['activeTurn']> | undefined) => {
    const userItemId = active && readAgentJournalTurn(active.item.body)?.userItemId
    if (!active || !userItemId || (counted && batch.asked?.get(id) !== active.item.itemId)) {
      return
    }
    const asks = prompts.movePrompts(work)
    if (counted && !batch.warned && !asks.promptIds.length) {
      return
    }
    return { itemId: active.item.itemId, turnId: active.turnId, userItemId, ...asks }
  }
  const pinStopped = async (
    id: string,
    cut: Awaited<ReturnType<typeof preview.list>>[number],
    switchedAt: number,
    valid: () => boolean
  ) => {
    const record = store.getRecord(id)
    if (!record) {
      return 'changed' as const
    }
    const pinned = await host.serialize(id, async () => {
      if (!(await selected.stillStopped(id, cut.turnItemId)) || !valid()) {
        return false
      }
      if (chatAccountId(record) !== accountId) {
        await commitAccountMove(
          store,
          record,
          { accountId },
          () => {
            if (!valid()) {
              throw new Error('Account selection changed')
            }
          },
          true
        )
      }
      return true
    })
    if (!pinned) {
      return 'changed' as const
    }
    const usable = await quotaCheck(pick, true)
    if (usable && current()) {
      void selected.continueOne(id, {
        provider,
        switchedAt,
        current,
        assignment,
        usable,
        cutIds: new Set([cut.cutId])
      })
    }
    return undefined
  }
  const inspect = async (id: string, starting?: boolean, listed?: string) => {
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
      auto: provider !== 'claude' && pick.auto
    })
    if (reserved.size) {
      if (batch.pressed && cut && cut.source !== accountId) {
        const valid = () => current() && open() && keyFor(id) === key
        return {
          key,
          live: false,
          limitTurn: cut.turnItemId,
          run: () => pinStopped(id, cut, switchedAt, valid)
        }
      }
      const usable = cut?.eligible && (await (room ??= quotaCheck(pick, starting)))
      if (usable && usable(cut.source, cut.model) && keyFor(id) === key) {
        const cutIds = new Set([cut.cutId])
        return {
          key,
          live: false,
          limitTurn: cut.turnItemId,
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
    const work = session && (await host.currentWork(id))
    const active = work?.activeTurn()
    const bot = host.deps.isBotHome?.(record.location.workspaceId) === true
    const turn = work && !bot ? moveTurn(id, work, active) : undefined
    const queue = session && (await prompts.captureMoveQueue(session.journal))
    const finishes =
      writer && (bot || (active ? !turn : !work || work.working() || !!queue?.pending))
    if (!finishes && queue && (queue.pending || queue.floor || queue.pauses.length)) {
      return queue.pending ? waiting : undefined
    }
    return {
      key,
      live: !!writer && !finishes,
      working: !!writer && !!turn && !turn.promptIds.length,
      turn: turn?.itemId,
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
          beginChatWorkerMove: runtime.parts.chatHost.beginChatWorkerMove,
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
      rows.set(id, (starting) => inspect(id, starting, listed || undefined))
    } else if (provider === 'claude' && !batch.pressed) {
      const record = store.getRecord(id)
      if (
        record?.provider === provider &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        isOwnerFiled(record.location.workspaceId) &&
        !host.deps.ephemeralSession?.(id) &&
        chatAccountId(record) !== undefined &&
        chatAccountId(record) !== accountId
      ) {
        batch.unavailable = (batch.unavailable ?? 0) + 1
      }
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
}

export async function quotaCheck(pick: Pick, starting = false) {
  const { runtime, provider, accountId, current, adapter } = pick
  const service = runtime.parts.host.accounts.usageRateLimits()
  if (!current() || (starting && !service)) {
    return
  }
  // Only a known limit rules out an offer. Sending still requires proof of room.
  const room =
    starting && service
      ? await selectedAccountRoom(service, pick, current, adapter?.targetHold)
      : undefined
  return (source: string | null, model?: string, group?: string) => {
    const demand = deriveAccountQuotaDemand({ provider, model, group })
    const now = Date.now()
    return (
      source !== accountId &&
      pick.running() &&
      adapter?.targetHold?.(accountId, demand, now) === undefined &&
      (!room || room(demand, now))
    )
  }
}
