import { useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  TERMINAL_PROMPT_QUEUE_SUBSCRIBE_METHOD,
  TERMINAL_PROMPT_QUEUE_UPDATE_METHOD,
  isTerminalPromptQueueEvent,
  type TerminalPromptQueueEvent,
  type TerminalPromptQueueOp,
  type TerminalPromptQueueSnapshot,
  type TerminalPromptQueueUpdateResult
} from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'

const LOCAL_TARGET = { kind: 'local' } as const
const RESUBSCRIBE_DELAY_MS = 2000

/** What this window keeps for a pane's queue that the host never sees: open state and unsent text. */
export type PromptQueuePaneUi = {
  open: boolean
  draft: string
  /** An edit the person has not saved, kept while the queue is folded. */
  edit: { itemId: string; text: string } | null
}

const CLOSED_UI: PromptQueuePaneUi = { open: false, draft: '', edit: null }

const queues = new Map<string, TerminalPromptQueueSnapshot>()
const paneUi = new Map<string, PromptQueuePaneUi>()
const listeners = new Set<() => void>()
// Names this window's edit locks, so the host releases them if the window goes away.
const subscriberId = `prompt-queue-${createNonSecureContextUuid()}`
let subscription: { unsubscribe: () => void } | null = null
let subscribing = false
let attempt = 0

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function applyEvent(event: TerminalPromptQueueEvent): void {
  if (event.reset) {
    queues.clear()
  }
  for (const snapshot of event.queues) {
    const held = queues.get(snapshot.paneKey)
    // A unary reply can land before an older stream frame; keep the newer content.
    if (!held || snapshot.revision >= held.revision) {
      queues.set(snapshot.paneKey, snapshot)
    }
  }
  for (const paneKey of event.removedPaneKeys) {
    queues.delete(paneKey)
  }
  notify()
}

function ensureSubscribed(): void {
  if (subscription || subscribing) {
    return
  }
  subscribing = true
  const current = ++attempt
  const live = (): boolean => attempt === current
  // An error or close can arrive before the handle does; that attempt failed and is retried.
  const lose = (): void => {
    if (!live()) {
      return
    }
    attempt += 1
    subscribing = false
    subscription?.unsubscribe()
    subscription = null
    setTimeout(ensureSubscribed, RESUBSCRIBE_DELAY_MS)
  }
  void subscribeRuntimeRpc(
    LOCAL_TARGET,
    TERMINAL_PROMPT_QUEUE_SUBSCRIBE_METHOD,
    { subscriberId },
    {
      onEvent: (result) => {
        if (live() && isTerminalPromptQueueEvent(result)) {
          applyEvent(result)
        }
      },
      onError: lose,
      onClose: lose
    }
  ).then((handle) => {
    if (live()) {
      subscribing = false
      subscription = handle
    } else {
      handle.unsubscribe()
    }
  }, lose)
}

function subscribe(listener: () => void): () => void {
  ensureSubscribed()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePromptQueueSnapshot(paneKey: string): TerminalPromptQueueSnapshot | null {
  return useSyncExternalStore(
    subscribe,
    () => queues.get(paneKey) ?? null,
    () => null
  )
}

export function usePromptQueuePaneUi(paneKey: string): PromptQueuePaneUi {
  return useSyncExternalStore(
    subscribe,
    () => paneUi.get(paneKey) ?? CLOSED_UI,
    () => CLOSED_UI
  )
}

export function updatePromptQueuePaneUi(paneKey: string, patch: Partial<PromptQueuePaneUi>): void {
  const next = { ...(paneUi.get(paneKey) ?? CLOSED_UI), ...patch }
  if (!next.open && !next.draft && !next.edit) {
    paneUi.delete(paneKey)
  } else {
    paneUi.set(paneKey, next)
  }
  notify()
}

export function readPromptQueuePaneUi(paneKey: string): PromptQueuePaneUi {
  return paneUi.get(paneKey) ?? CLOSED_UI
}

export function togglePromptQueueOpen(paneKey: string): void {
  updatePromptQueuePaneUi(paneKey, { open: !(paneUi.get(paneKey)?.open ?? false) })
}

export function promptQueueSubscriberId(): string {
  return subscriberId
}

/** Sends one person's change to the pane's host; the reply's snapshot shows at once. */
export async function updatePromptQueue(
  paneKey: string,
  op: TerminalPromptQueueOp
): Promise<TerminalPromptQueueUpdateResult> {
  const pane = parsePaneKey(paneKey)
  if (!pane) {
    return { ok: false, refused: 'no-terminal', snapshot: null }
  }
  const result = await callRuntimeRpc<TerminalPromptQueueUpdateResult>(
    LOCAL_TARGET,
    TERMINAL_PROMPT_QUEUE_UPDATE_METHOD,
    { tabId: pane.tabId, leafId: pane.leafId, op },
    { timeoutMs: 15_000 }
  )
  if (result.snapshot) {
    applyEvent({ queues: [result.snapshot], removedPaneKeys: [] })
  }
  return result
}
