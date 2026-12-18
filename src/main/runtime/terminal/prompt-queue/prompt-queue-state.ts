import type {
  TerminalPromptQueueAgent,
  TerminalPromptQueueItemState,
  TerminalPromptQueueOp,
  TerminalPromptQueueOpRefusal,
  TerminalPromptQueuePauseReason,
  TerminalPromptQueueSnapshot,
  TerminalPromptQueueUncertainCause,
  TerminalPromptQueueWaitReason
} from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import {
  TERMINAL_PROMPT_QUEUE_MAX_ITEMS,
  TERMINAL_PROMPT_QUEUE_MAX_TEXT_LENGTH
} from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'

/** The agent session an item was queued for; only that session may receive it. */
export type PromptQueueBinding = {
  ptyId: string
  processIncarnation: string
  generation: number
  agent: TerminalPromptQueueAgent
  /** Advances when the host sees the agent leave the PTY, so a relaunch in the same shell is a new session. */
  agentEpoch: number
}

export type PromptQueueItemRecord = {
  id: string
  text: string
  enqueuedAt: number
  binding: PromptQueueBinding
  state: TerminalPromptQueueItemState
  uncertainCause?: TerminalPromptQueueUncertainCause
}

export type PromptQueueRecord = {
  paneKey: string
  revision: number
  items: PromptQueueItemRecord[]
  paused: TerminalPromptQueuePauseReason | null
  waiting: TerminalPromptQueueWaitReason | null
  editing: { itemId: string; subscriberId: string } | null
}

/** Only these may be sent, edited, moved or deleted; every other state belongs to the host. */
const EDITABLE: ReadonlySet<TerminalPromptQueueItemState> = new Set(['pending'])
const DELETABLE: ReadonlySet<TerminalPromptQueueItemState> = new Set(['pending', 'orphaned'])

export function sameBinding(a: PromptQueueBinding, b: PromptQueueBinding): boolean {
  return (
    a.ptyId === b.ptyId &&
    a.processIncarnation === b.processIncarnation &&
    a.generation === b.generation &&
    a.agent === b.agent &&
    a.agentEpoch === b.agentEpoch
  )
}

export function createPromptQueueRecord(paneKey: string): PromptQueueRecord {
  return { paneKey, revision: 0, items: [], paused: null, waiting: null, editing: null }
}

export function validateQueuedText(text: string): TerminalPromptQueueOpRefusal | null {
  if (text.trim().length === 0) {
    return 'empty-text'
  }
  return text.length > TERMINAL_PROMPT_QUEUE_MAX_TEXT_LENGTH ? 'too-long' : null
}

export type PromptQueueOpContext = {
  /** The session a new item binds to; null when no supported agent runs in the pane now. */
  binding: PromptQueueBinding | null
  newItemId: () => string
  now: number
}

/**
 * Applies one person's operation. Pure: the caller publishes and re-evaluates. Items the host has
 * locked (sending, running, uncertain) never move, change or disappear here, except that an
 * uncertain item is resolved only by an explicit answer.
 */
export function applyPromptQueueOp(
  queue: PromptQueueRecord,
  op: TerminalPromptQueueOp,
  ctx: PromptQueueOpContext
): TerminalPromptQueueOpRefusal | null {
  switch (op.kind) {
    case 'enqueue': {
      if (!ctx.binding) {
        return 'no-agent'
      }
      const invalid = validateQueuedText(op.text)
      if (invalid) {
        return invalid
      }
      if (queue.items.length >= TERMINAL_PROMPT_QUEUE_MAX_ITEMS) {
        return 'full'
      }
      queue.items.push({
        id: ctx.newItemId(),
        text: op.text,
        enqueuedAt: ctx.now,
        binding: ctx.binding,
        state: 'pending'
      })
      return null
    }
    case 'remove': {
      const index = queue.items.findIndex((item) => item.id === op.itemId)
      if (index === -1) {
        return 'not-found'
      }
      if (!DELETABLE.has(queue.items[index]!.state)) {
        return 'locked'
      }
      queue.items.splice(index, 1)
      if (queue.editing?.itemId === op.itemId) {
        queue.editing = null
      }
      return null
    }
    case 'move-to-front': {
      const index = queue.items.findIndex((item) => item.id === op.itemId)
      if (index === -1) {
        return 'not-found'
      }
      if (!EDITABLE.has(queue.items[index]!.state)) {
        return 'locked'
      }
      // Ahead of every other pending item, never ahead of one the host already holds.
      const firstPending = queue.items.findIndex((item) => item.state === 'pending')
      if (firstPending === index) {
        return null
      }
      const [item] = queue.items.splice(index, 1)
      queue.items.splice(firstPending, 0, item!)
      return null
    }
    case 'begin-edit': {
      const item = queue.items.find((entry) => entry.id === op.itemId)
      if (!item) {
        return 'not-found'
      }
      // One editor at a time: another client can neither take the edit over nor open a second one.
      if (
        !EDITABLE.has(item.state) ||
        (queue.editing &&
          (queue.editing.itemId !== op.itemId || queue.editing.subscriberId !== op.subscriberId))
      ) {
        return 'locked'
      }
      queue.editing = { itemId: op.itemId, subscriberId: op.subscriberId }
      return null
    }
    case 'save-edit': {
      const item = queue.items.find((entry) => entry.id === op.itemId)
      if (!item) {
        return 'not-found'
      }
      if (!EDITABLE.has(item.state) || editedByOther(queue, op.itemId, op.subscriberId)) {
        return 'locked'
      }
      const invalid = validateQueuedText(op.text)
      if (invalid) {
        return invalid
      }
      item.text = op.text
      if (queue.editing?.itemId === op.itemId) {
        queue.editing = null
      }
      return null
    }
    case 'cancel-edit': {
      if (
        queue.editing?.itemId === op.itemId &&
        !editedByOther(queue, op.itemId, op.subscriberId)
      ) {
        queue.editing = null
      }
      return null
    }
    case 'pause': {
      queue.paused ??= 'user'
      return null
    }
    case 'resume': {
      // An unconfirmed delivery is answered item by item, never by resuming past it.
      if (queue.items.some((item) => item.state === 'uncertain')) {
        return 'locked'
      }
      queue.paused = null
      return null
    }
    case 'resolve-uncertain': {
      const index = queue.items.findIndex((item) => item.id === op.itemId)
      if (index === -1) {
        return 'not-found'
      }
      const item = queue.items[index]!
      if (item.state !== 'uncertain') {
        return 'locked'
      }
      if (op.outcome === 'sent') {
        queue.items.splice(index, 1)
      } else {
        item.state = 'pending'
        delete item.uncertainCause
        // A new attempt gets a new id, so a late answer about the last one cannot settle it.
        item.id = ctx.newItemId()
      }
      // The answer is what the pause waited for; any other pause reason stays.
      if (
        queue.paused === 'uncertain' &&
        !queue.items.some((entry) => entry.state === 'uncertain')
      ) {
        queue.paused = null
      }
      return null
    }
  }
}

function editedByOther(queue: PromptQueueRecord, itemId: string, subscriberId: string): boolean {
  return queue.editing?.itemId === itemId && queue.editing.subscriberId !== subscriberId
}

/** Every pending item queued for another session can never be sent: the session it named is gone. */
export function orphanItemsNotBoundTo(
  queue: PromptQueueRecord,
  current: PromptQueueBinding | null
): boolean {
  let changed = false
  for (const item of queue.items) {
    if (item.state === 'pending' && (!current || !sameBinding(item.binding, current))) {
      item.state = 'orphaned'
      changed = true
      if (queue.editing?.itemId === item.id) {
        queue.editing = null
      }
    }
  }
  return changed
}

export function projectPromptQueueSnapshot(queue: PromptQueueRecord): TerminalPromptQueueSnapshot {
  const live = queue.items.find((item) => item.state !== 'orphaned') ?? queue.items.at(-1)
  return {
    paneKey: queue.paneKey,
    revision: queue.revision,
    agent: live?.binding.agent ?? null,
    items: queue.items.map((item) => ({
      id: item.id,
      text: item.text,
      state: item.state,
      enqueuedAt: item.enqueuedAt,
      ...(item.uncertainCause ? { uncertainCause: item.uncertainCause } : {})
    })),
    paused: queue.paused,
    waiting: queue.waiting,
    editingItemId: queue.editing?.itemId ?? null
  }
}
