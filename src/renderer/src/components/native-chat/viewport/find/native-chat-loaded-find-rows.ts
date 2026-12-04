import { automationRunInstructions } from '../../../../../../shared/automations/automation-run-message'
import { positionsRevisedFrom } from '../../../../../../shared/agent-session/view/revised-in-place-lists'
import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { buildLocaleLowercaseIndex } from '../../../../../../shared/locale-lowercase-index'
import {
  NATIVE_CHAT_FIND_SEGMENT_BREAK,
  scanNativeChatFindMatches
} from '../../../../../../shared/native-chat/find/native-chat-find-match-count'
import { nativeChatFindText } from '../../../../../../shared/native-chat/find/native-chat-find-text'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { isTextSearchQueryTooLarge } from '../../../../../../shared/text-search/text-match-ranges'
import { setWithLRU } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatRowCopyText } from '../../messages/actions/native-chat-message-copy-text'

export type NativeChatLoadedFindRow = { index: number; messageId: string; count: number }
type FindSnapshot = { query: string; rows: readonly NativeChatLoadedFindRow[]; incomplete: boolean }

const SLICE_MS = 4

function caseFold(text: string): string {
  return buildLocaleLowercaseIndex(text, false).text
}

function searchableMarkdown(markdown: string): string {
  const text = markdown.trim()
  return /^[\p{L}\p{N} ]*$/u.test(text) ? text : nativeChatFindText(markdown)
}

function messageTextReader(): (message: NativeChatMessage) => string {
  const byObject = new WeakMap<NativeChatMessage, string>()
  const byRevision = new Map<
    string,
    { revision: number | undefined; source: string; text: string }
  >()

  return (message) => {
    const cached = byObject.get(message)
    if (cached !== undefined) {
      return cached
    }
    const markdown = message.drawnMarkdown ?? nativeChatRowCopyText(message)
    const run = message.automationRun
    const parts = run
      ? [run.automation.name, automationRunInstructions(markdown, run), run.event?.text ?? '']
      : [markdown]
    const source = parts.join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
    const revision = message.journalRevision
    const prior = byRevision.get(message.id)
    // Event grouping copies the survivor even when the journal text did not change.
    if (prior && revision === prior.revision && source === prior.source) {
      byObject.set(message, prior.text)
      return prior.text
    }
    const text = caseFold(
      parts
        .map((part, index) => (run && index === 0 ? part : searchableMarkdown(part)))
        .join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
    )
    byObject.set(message, text)
    if (message.mergedEvents) {
      setWithLRU(byRevision, message.id, { revision, source, text }, 1024)
    }
    return text
  }
}

/** Project loaded prose newest first, doing a few milliseconds of work per animation frame. */
export function createNativeChatLoadedFindIndex() {
  const listeners = new Set<() => void>()
  const readText = messageTextReader()
  const hits = new Map<number, NativeChatLoadedFindRow>()
  const changed = new Set<number>()
  let slots: readonly NativeChatTranscriptSlot[] | undefined
  let unfolded = false
  let snapshot: FindSnapshot = { query: '', rows: [], incomplete: false }
  let foldedQuery = ''
  let frame: number | undefined
  let fullScan: Generator<void> | undefined
  let patch: Generator<void> | undefined
  let publicationPending = false
  let hitsChanged = false

  function publish(rows: FindSnapshot['rows'], incomplete: boolean): void {
    snapshot = { query: snapshot.query, rows, incomplete }
    if (!publicationPending) {
      publicationPending = true
      queueMicrotask(() => {
        publicationPending = false
        listeners.forEach((listener) => listener())
      })
    }
  }

  function* scanSlot(index: number): Generator<void> {
    const slot = slots?.[index]
    let count = 0
    const add = (text: string): void => {
      if (unfolded) {
        count += scanNativeChatFindMatches(text, foldedQuery).count
      }
    }
    if (slot?.kind === 'message' && slot.drawsMessage && !slot.folded && !slot.receipt) {
      if (slot.needsYou) {
        for (const ask of slot.needsYou) {
          add(caseFold(ask.question))
          yield
        }
      } else {
        const updates = slot.updates ?? [slot.message]
        for (let at = updates.length - 1; at >= 0; at--) {
          const message = updates[at]!
          add(readText(message))
          yield
          for (const earlier of message.mergedEvents ?? []) {
            add(readText(earlier))
            yield
          }
        }
      }
    }
    if (slots?.[index] === slot) {
      if (count > 0 && slot?.kind === 'message') {
        const before = hits.get(index)
        if (before?.messageId !== slot.message.id || before.count !== count) {
          hits.set(index, { index, messageId: slot.message.id, count })
          hitsChanged = true
        }
      } else if (hits.delete(index)) {
        hitsChanged = true
      }
    }
    yield
  }

  function* scanRows(): Generator<void> {
    for (let index = (slots?.length ?? 0) - 1; index >= 0; index--) {
      yield* scanSlot(index)
    }
  }

  function schedule(): void {
    if (frame === undefined) {
      frame = requestAnimationFrame(runSlice)
    }
  }

  function runSlice(): void {
    frame = undefined
    const deadline = performance.now() + SLICE_MS
    do {
      const next = changed.values().next().value
      if (!patch && next !== undefined) {
        changed.delete(next)
        patch = scanSlot(next)
      }
      if (patch) {
        if (patch.next().done) {
          patch = undefined
        }
      } else if (fullScan) {
        if (fullScan.next().done) {
          fullScan = undefined
        }
      } else {
        const incomplete = !unfolded && foldedQuery !== ''
        if (hitsChanged || snapshot.incomplete !== incomplete) {
          const rows = hitsChanged
            ? [...hits.values()].sort((a, b) => a.index - b.index)
            : snapshot.rows
          hitsChanged = false
          publish(rows, incomplete)
        }
        return
      }
    } while (performance.now() < deadline)
    schedule()
  }

  function restart(): void {
    hits.clear()
    hitsChanged = false
    changed.clear()
    patch = undefined
    fullScan = slots?.length ? scanRows() : undefined
    if (fullScan) {
      publish([], foldedQuery !== '')
      schedule()
    } else {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
        frame = undefined
      }
      publish([], false)
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setQuery(query: string): void {
      if (query !== snapshot.query) {
        snapshot = { ...snapshot, query }
        foldedQuery = isTextSearchQueryTooLarge(query) ? '' : caseFold(query)
        if (unfolded) {
          restart()
        } else {
          publish([], foldedQuery !== '' && !!slots?.length)
        }
      }
    },
    setSlots(next: typeof slots, nextUnfolded = true): void {
      const previous = slots
      const wasUnfolded = unfolded
      if (next === previous && nextUnfolded === wasUnfolded) {
        return
      }
      slots = next
      unfolded = nextUnfolded
      if (
        previous &&
        next &&
        wasUnfolded === unfolded &&
        stageBesideStreamedText(previous) === stageBesideStreamedText(next)
      ) {
        const positions = positionsRevisedFrom(next, previous)
        if (positions) {
          positions.forEach((index) => changed.add(index))
        } else {
          next.forEach((slot, index) => {
            if (slot !== previous[index]) {
              changed.add(index)
            }
          })
        }
        if (changed.size) {
          schedule()
        }
      } else {
        if (!next) {
          snapshot = { ...snapshot, query: '' }
          foldedQuery = ''
        }
        restart()
      }
    }
  }
}

export type NativeChatLoadedFindIndex = ReturnType<typeof createNativeChatLoadedFindIndex>
