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
  findStructuredAgentSessionPendingSend,
  chatSendTimers,
  publishStructuredAgentSessionSends,
  holdStructuredAgentSessionSends,
  structuredAgentSessionSendsHeld
} from '../structured-agent-session-pending-sends'
import { sendStructuredAgentSessionMessage } from './structured-agent-session-message-sender'
import {
  installStructuredAgentSessionSendTeardown,
  stopStructuredAgentSessionPendingSend
} from './structured-agent-session-send-runtime'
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

// From the start of the storage write until dispatch is handed to the live sender.
const claiming = new WeakMap<DelayedChatSend, ChatTimerRecord>()
const pendingDispatch = new WeakMap<DelayedChatSend, string>()

function withdrawOnHide(row: DelayedChatSend, sessionId: string, record: ChatTimerRecord) {
  const claim = claiming.get(row)
  if (claim) {
    noteUnissuedTimer(claim)
    return
  }
  const messageId = pendingDispatch.get(row)
  if (
    messageId &&
    findStructuredAgentSessionPendingSend(sessionId, messageId)?.issued === false &&
    stopStructuredAgentSessionPendingSend(sessionId, messageId)
  ) {
    noteUnissuedTimer(record)
  }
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
  let changing = false
  let stopped = false

  function resumeEditor() {
    if (!stopped && current() && dueAt > Date.now()) {
      void save(text)
    }
  }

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

  // The pending write owns this revision, but Stop can still withdraw its intent.
  async function write(next: ChatTimerRecord | null): Promise<boolean> {
    if (changing || !current()) {
      return false
    }
    changing = true
    stopped = false
    try {
      if (await store.replace(record, next)) {
        return true
      }
      if (current()) {
        detach()
        await restoreChatTimers(sessionId, address.target, store)
      }
    } catch {
      storageError(sessionId)
      changing = false
    }
    return false
  }

  async function change(next: ChatTimerRecord | null, editor?: AbortSignal): Promise<boolean> {
    if (!(await write(next)) || !current()) {
      return false
    }
    if (!next) {
      detach()
      return true
    }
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
    if (!editor) {
      stopped = true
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
    return validMessage(next) && change(next)
  }

  async function deliver(deadline: number) {
    if (store.isCurrent?.() === false) {
      detach()
      return
    }
    if (state === 'sending' || structuredAgentSessionSendsHeld(sessionId)) {
      await pause()
      return
    }
    if (changing || !current()) {
      return
    }
    const claim = update({ state: 'sending', claimId: createNonSecureContextUuid() })
    claiming.set(row, claim)
    const acquired = await write(claim)
    claiming.delete(row)
    if (!acquired) {
      return
    }
    if (stopped || !current() || store.isCurrent?.() === false) {
      await settleClaim(address, store, claim, row, false)
      return
    }
    const sending = showTimer(address, claim, store, true)
    // An interrupted claim stays visible for review. Never replay a send whose outcome is unknown.
    const sent = sendStructuredAgentSessionMessage({
      ...address,
      text,
      delayed,
      onCreated: (messageId) => pendingDispatch.set(sending, messageId),
      delayDeadline: deadline,
      scheduledAt: record.scheduledAt,
      attachments: record.attachments,
      options: record.options,
      selection: record.selection,
      optionsAgent: record.optionsAgent,
      targetSelection: record.targetSelection,
      skills: record.skills,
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

  const row: DelayedChatSend = {
    id,
    text,
    dueAt,
    state: state === 'sending' && !issuing ? 'unknown' : state,
    revision: record.revision,
    scope: store.scope,
    steer: Boolean(delayed.turnId),
    attachmentCount: record.attachments.length,
    cancel: () => change(null),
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
    if (!validMessage(record) || !(await store.replace(null, record))) {
      return null
    }
    if (signal.aborted || store.isCurrent?.() === false) {
      await store.replace(record, null)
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
      const withdrawn = wasUnissuedTimer(saved)
      if ((current && current.revision >= saved.revision && !withdrawn) || !validMessage(saved)) {
        continue
      }
      let record = saved
      if (withdrawn || (saved.state === 'armed' && saved.dueAt <= Date.now())) {
        record = { ...saved, revision: saved.revision + 1, state: 'held' }
        if (!(await store.replace(saved, record)) || !active()) {
          continue
        }
      }
      showTimer({ sessionId, target }, record, store)
    }
  } catch {
    storageError(sessionId)
  }
}
