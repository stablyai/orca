import {
  claiming,
  pendingDispatch,
  withdrawOnHide,
  clearWithdrawal,
  insertTimer,
  removeWithdrawn,
  timerWithdrawal,
  withdrawTimer
} from './delayed-chat-withdrawal'
import { emitNativeChatMessageSent } from '../../telemetry/native-chat-telemetry'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  structuredAgentSessionSendBody,
  type DelayedChatTarget
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { SendBody } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  type DelayedChatSend,
  chatSendTimers,
  publishStructuredAgentSessionSends,
  holdStructuredAgentSessionSends,
  structuredAgentSessionSendsHeld
} from '../structured-agent-session-pending-sends'
import { sendStructuredAgentSessionMessage } from './structured-agent-session-message-sender'
import { installStructuredAgentSessionSendTeardown } from './structured-agent-session-send-runtime'
import {
  timerRecord,
  noteUnissuedTimer,
  wasUnissuedTimer,
  MAX_CHAT_DELAY_SECONDS,
  type TimerStore,
  type ChatTimerRecord
} from './delayed-chat-storage'

type Input = Parameters<typeof sendStructuredAgentSessionMessage>[0] & {
  delayed: DelayedChatTarget
}
type Address = Pick<Input, 'sessionId' | 'target'>

function storageError(sessionId: string) {
  publishStructuredAgentSessionSends(sessionId, {
    notice: translate(
      'chatTimer.storage',
      'Couldn’t save the timer. Check the message before trying again.'
    )
  })
}

function validMessage(row: ChatTimerRecord) {
  return SendBody.safeParse(structuredAgentSessionSendBody(row.text, row.attachments, row.skills))
    .success
}

function reviewClaim(
  address: Address,
  store: TimerStore,
  claim: ChatTimerRecord,
  owner: DelayedChatSend
) {
  if (chatSendTimers(address.sessionId).includes(owner)) {
    showTimer(address, claim, store)
  }
}

// A detached renderer still owes the durable hand-back, but must not recreate its UI.
async function settleClaim(
  address: Address,
  store: TimerStore,
  claim: ChatTimerRecord,
  owner: DelayedChatSend,
  recorded: boolean
) {
  const { sessionId } = address
  const next = recorded ? null : { ...claim, revision: claim.revision + 1, state: 'held' as const }
  try {
    if (!(await store.replace(claim, next))) {
      if (chatSendTimers(sessionId).includes(owner)) {
        owner.detach()
        await restoreChatTimers(sessionId, address.target, store)
      }
      return
    }
    if (!chatSendTimers(sessionId).includes(owner)) {
      return
    }
    if (next) {
      showTimer(address, next, store)
    } else {
      owner.detach()
    }
  } catch {
    reviewClaim(address, store, claim, owner)
    storageError(sessionId)
  }
}

async function dispatchClaim(
  address: Address,
  store: TimerStore,
  claim: ChatTimerRecord,
  deadline: number
) {
  const { text, delayed } = claim
  const sending = showTimer(address, claim, store, true)
  // An interrupted claim stays visible for review. Never replay a send whose outcome is unknown.
  const sent = sendStructuredAgentSessionMessage({
    ...address,
    text,
    delayed,
    onCreated: (messageId) => pendingDispatch.set(sending, messageId),
    delayDeadline: deadline,
    scheduledAt: claim.scheduledAt,
    attachments: claim.attachments,
    options: claim.options,
    selection: claim.selection,
    optionsAgent: claim.optionsAgent,
    targetSelection: claim.targetSelection,
    skills: claim.skills,
    delivery: delayed.turnId ? undefined : 'queue-if-active',
    callerKeepsText: true
  })
  const outcome = await sent?.outcome
  pendingDispatch.delete(sending)
  if (outcome === 'unconfirmed') {
    reviewClaim(address, store, claim, sending)
    return
  }
  if (outcome === 'recorded') {
    emitNativeChatMessageSent({
      agent: delayed.agent,
      runtime: address.target.kind === 'local' ? 'local' : 'remote'
    })
  }
  await settleClaim(address, store, claim, sending, outcome === 'recorded')
}

function timerActions(
  address: Address,
  record: ChatTimerRecord,
  store: TimerStore,
  owner: () => DelayedChatSend,
  stopTimeout: () => void
) {
  const { sessionId } = address
  const { state, dueAt } = record
  const current = () => chatSendTimers(sessionId).includes(owner())
  let writing: Promise<ChatTimerRecord | null> | undefined
  let cancellation: Promise<boolean> | undefined
  let stopped = false

  async function reload() {
    if (current()) {
      owner().detach()
      await restoreChatTimers(sessionId, address.target, store)
    }
  }

  async function commit(next: ChatTimerRecord) {
    try {
      if (await store.replace(record, next)) {
        return next
      }
      await reload()
      return null
    } catch {
      storageError(sessionId)
      return record
    }
  }

  // Cancel waits for the exact revision won by this row, including a claim not yet dispatched.
  async function remove() {
    const saved = writing ? await writing : record
    if (!saved) {
      clearWithdrawal(record)
      return false
    }
    try {
      if (await removeWithdrawn(saved, store)) {
        clearWithdrawal(record)
        owner().detach()
        return true
      }
      await reload()
    } catch {
      if (current()) {
        const recover = state === 'sending' ? saved : { ...saved, state: 'held' as const }
        showTimer(address, recover, store)
      }
      storageError(sessionId)
    }
    return false
  }

  function cancel() {
    if (!current()) {
      return Promise.resolve(false)
    }
    stopTimeout()
    withdrawTimer(record, 'cancel')
    const claim = claiming.get(owner())
    if (claim) {
      noteUnissuedTimer(claim)
    }
    cancellation ??= remove()
    return cancellation
  }

  async function write(next: ChatTimerRecord) {
    if (writing || cancellation || !current()) {
      return false
    }
    writing = commit(next)
    const saved = await writing
    if (saved === record) {
      writing = undefined
      if (stopped && !cancellation && current()) {
        showTimer(address, { ...record, state: 'held' }, store)
      }
    }
    return saved === next
  }

  async function change(next: ChatTimerRecord, editor?: AbortSignal) {
    if (!(await write(next)) || cancellation || !current()) {
      return false
    }
    clearWithdrawal(record)
    const replacement = showTimer(address, next, store, false, stopped ? undefined : editor)
    if (stopped && next.state === 'armed') {
      await replacement.pause()
      return false
    }
    return true
  }

  const update = (patch: Partial<ChatTimerRecord>) => ({
    ...record,
    ...patch,
    revision: record.revision + 1
  })
  async function pause(editor?: AbortSignal) {
    if (!editor && current()) {
      stopped = true
      stopTimeout()
      if (state === 'armed') {
        withdrawTimer(record, 'hold')
      }
      const claim = claiming.get(owner())
      if (claim) {
        noteUnissuedTimer(claim)
      }
    }
    return state === 'armed'
      ? change(update({ state: 'held' }), editor)
      : state === 'held' && current()
  }

  async function save(nextText: string, delayMs?: number) {
    if (state === 'sending' || (!nextText.trim() && !record.attachments.length)) {
      return false
    }
    const now = Date.now()
    const deadline = delayMs === undefined ? dueAt : now + delayMs
    if (deadline <= now || (delayMs !== undefined && !validDelay(delayMs))) {
      return false
    }
    const next = update({
      text: nextText,
      state: 'armed',
      dueAt: deadline,
      ...(delayMs === undefined ? {} : { scheduledAt: now })
    })
    if (!validMessage(next) || writing || cancellation || timerWithdrawal(record) === 'cancel') {
      return false
    }
    stopped = false
    return change(next)
  }

  async function deliver(deadline: number) {
    if (store.isCurrent?.() === false) {
      owner().detach()
      return
    }
    if (state === 'sending' || structuredAgentSessionSendsHeld(sessionId)) {
      await pause()
      return
    }
    if (writing || !current()) {
      return
    }
    const withdrawal = timerWithdrawal(record)
    if (withdrawal === 'cancel') {
      await cancel()
      return
    }
    if (state === 'armed' && (stopped || withdrawal === 'hold')) {
      await pause()
      return
    }
    const claim = update({ state: 'sending', claimId: createNonSecureContextUuid() })
    claiming.set(owner(), claim)
    const acquired = await write(claim)
    claiming.delete(owner())
    // A click can cancel this write while the claim is waiting for IndexedDB.
    if (cancellation) {
      await cancellation
      return
    }
    if (!acquired) {
      return
    }
    if (timerWithdrawal(record) === 'cancel') {
      await cancel()
      return
    }
    const hold = state === 'armed' && timerWithdrawal(record) === 'hold'
    if (stopped || !current() || store.isCurrent?.() === false || hold) {
      if (hold) {
        clearWithdrawal(record)
      }
      await settleClaim(address, store, claim, owner(), false)
      return
    }
    if (withdrawal === 'hold') {
      clearWithdrawal(record)
    }
    await dispatchClaim(address, store, claim, deadline)
  }

  function resumeEditor() {
    if (!stopped && current() && dueAt > Date.now()) {
      void save(record.text)
    }
  }

  return { cancel, pause, save, deliver, resumeEditor }
}

function showTimer(
  address: Address,
  record: ChatTimerRecord,
  store: TimerStore,
  issuing = false,
  resumeOnClose?: AbortSignal
): DelayedChatSend {
  const { sessionId } = address
  const { id, dueAt, state, text, delayed } = record
  let timeout: ReturnType<typeof setTimeout> | undefined
  const { cancel, pause, save, deliver, resumeEditor } = timerActions(
    address,
    record,
    store,
    () => row,
    () => clearTimeout(timeout)
  )
  const current = () => chatSendTimers(sessionId).includes(row)
  function detach(pageHide?: true) {
    if (pageHide) {
      withdrawOnHide(row, sessionId, record)
    }
    clearTimeout(timeout)
    resumeOnClose?.removeEventListener('abort', resumeEditor)
    if (current()) {
      publishStructuredAgentSessionSends(sessionId, {
        timers: chatSendTimers(sessionId).filter((t) => t !== row)
      })
    }
  }

  const row: DelayedChatSend = {
    id,
    text,
    dueAt,
    state: state === 'sending' && !issuing ? 'unknown' : state,
    revision: record.revision,
    scope: store.scope,
    steer: Boolean(delayed.turnId),
    attachmentCount: record.attachments.length,
    cancel,
    pause,
    save,
    detach,
    sendNow: () => deliver(Date.now() + 60_000)
  }
  const timers = chatSendTimers(sessionId)
  const prior = timers.find((t) => t.id === id)
  const next = [...timers.filter((t) => t !== prior), row].sort((a, b) => a.dueAt - b.dueAt)
  installStructuredAgentSessionSendTeardown()
  publishStructuredAgentSessionSends(sessionId, { timers: next })
  prior?.detach()
  if (resumeOnClose?.aborted) {
    resumeEditor()
  } else {
    resumeOnClose?.addEventListener('abort', resumeEditor, { once: true })
  }
  if (state === 'armed') {
    timeout = setTimeout(
      () => {
        if (Date.now() - dueAt > 60_000) {
          void pause()
        } else {
          void deliver(dueAt + 60_000)
        }
      },
      Math.max(0, dueAt - Date.now())
    )
  }
  return row
}

function validDelay(ms: number) {
  return Number.isSafeInteger(ms) && ms >= 1000 && ms <= MAX_CHAT_DELAY_SECONDS * 1000
}

export async function scheduleChatSend(
  input: Input,
  delayMs: number,
  store: TimerStore
): Promise<DelayedChatSend | null> {
  const { sessionId, target, delayed, options, selection, optionsAgent, targetSelection, skills } =
    input
  if (!validDelay(delayMs) || structuredAgentSessionSendsHeld(sessionId)) {
    return null
  }
  const release = holdStructuredAgentSessionSends(sessionId)
  installStructuredAgentSessionSendTeardown()
  const controller = new AbortController()
  publishStructuredAgentSessionSends(sessionId, { timerSave: controller })
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
  const scheduledAt = Date.now()
  try {
    // Persist resolved file paths, never a renderer-only upload callback or an unresolved chip.
    const { text, attachments = [] } = input.prepareAttachments
      ? await input.prepareAttachments(input, () => !signal.aborted, { signal })
      : input
    if (signal.aborted || store.isCurrent?.() === false) {
      return null
    }
    const record = timerRecord.parse({
      id: createNonSecureContextUuid(),
      revision: 1,
      scheduledAt,
      dueAt: scheduledAt + delayMs,
      state: 'armed',
      text,
      delayed,
      attachments,
      options,
      selection,
      optionsAgent,
      targetSelection,
      skills
    })
    if (!validMessage(record) || !(await insertTimer(store, record, signal))) {
      return null
    }
    return showTimer({ sessionId, target }, record, store)
  } finally {
    publishStructuredAgentSessionSends(sessionId, { timerSave: null })
    release()
  }
}

export async function restoreChatTimers(
  sessionId: string,
  target: Input['target'],
  store: TimerStore,
  active: () => boolean = () => true
) {
  try {
    const before = chatSendTimers(sessionId)
    const snapshot = await store.load()
    if (!active()) {
      return
    }
    const savedIds = new Set(snapshot.map((item) => item.id))
    for (const previous of before) {
      if (previous.scope === store.scope && !savedIds.has(previous.id)) {
        previous.detach()
      }
    }
    for (const saved of snapshot) {
      if (!active()) {
        return
      }
      const current = chatSendTimers(sessionId).find((t) => t.id === saved.id)
      const withdrawal = timerWithdrawal(saved)
      if (withdrawal === 'cancel') {
        if (current?.revision === saved.revision) {
          current.detach()
        }
        await removeWithdrawn(saved, store).catch(() => storageError(sessionId))
        continue
      }
      const withdrawn = wasUnissuedTimer(saved) || withdrawal === 'hold'
      if ((current && current.revision >= saved.revision && !withdrawn) || !validMessage(saved)) {
        continue
      }
      let record = saved
      if (withdrawn || (saved.state === 'armed' && saved.dueAt <= Date.now())) {
        record = { ...saved, revision: saved.revision + 1, state: 'held' }
        try {
          if (!(await store.replace(saved, record)) || !active()) {
            continue
          }
          clearWithdrawal(saved)
        } catch {
          storageError(sessionId)
          if (!active()) {
            return
          }
          record = { ...saved, state: 'held' }
        }
      }
      showTimer({ sessionId, target }, record, store)
    }
  } catch {
    storageError(sessionId)
  }
}
