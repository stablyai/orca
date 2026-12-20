import { useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  addBotMemoryFact,
  type BotMemoryFact,
  botMemoryDate,
  dropBotMemoryFact,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../shared/bot-memory-lines'

export type MemoryChange = () => Promise<void>

type ForgottenFact = { fact: string; retained: boolean }

export function useMemoryDraft() {
  const [text, setText] = useState('')
  // Keep the submitted change through refresh, until the user starts another draft.
  const submitted = useRef<MemoryChange | null>(null)
  // A hold blocks close-time saves. A confirmed inline removal also needs a fresh match.
  const forgetting = useRef(new Map<MemoryChange, ForgottenFact | null>())
  return {
    text,
    submitted,
    forgetting,
    canSaveOnClose: (matches?: (fact: string) => boolean) =>
      !submitted.current &&
      [...forgetting.current.values()].every(
        (hold) => hold?.retained && matches && !matches(hold.fact)
      ),
    update: (next: string) => {
      if (next !== '') {
        submitted.current = null
        forgetting.current.clear()
      }
      setText(next)
    }
  }
}

export function useInlineMemoryDraft(
  disk: string,
  facts: BotMemoryFact[],
  edited: BotMemoryFact | undefined,
  close: () => void
) {
  const draft = useMemoryDraft()
  const [revision, refreshed] = useReducer((value: number) => value + 1, 0)
  const added = (text: string): string => addBotMemoryFact('', text, botMemoryDate(new Date()))
  const projectedLine = (): string => {
    const source = edited && facts.find((entry) => entry.text === edited.text)
    return source
      ? editBotMemoryFact(disk.split(/\r?\n/)[source.line], { ...source, line: 0 }, draft.text)
      : added(draft.text)
  }
  const matches = (fact: string): boolean => dropBotMemoryFact(projectedLine(), fact).dropped > 0
  const editOnClose = (): { fact?: string; text: string } | null => {
    if (!draft.canSaveOnClose(matches)) {
      return null
    }
    if (!edited || draft.forgetting.current.size === 0) {
      return { fact: edited?.text, text: draft.text }
    }
    // A queued reword can resolve to a different row and restore the forgotten fact.
    const text = parseBotMemoryFacts(projectedLine())[0]?.text ?? draft.text
    // Supply the date separator if a dated addition would consume part of the words.
    return { text: parseBotMemoryFacts(added(text))[0]?.text === text ? text : `: ${text}` }
  }
  const reconcile = useEffectEvent(() => {
    for (const [change, hold] of draft.forgetting.current) {
      if (!hold || hold.retained) {
        continue
      }
      if (!matches(hold.fact)) {
        // A later refresh can reattach this draft to the original row before close.
        draft.forgetting.current.set(change, { ...hold, retained: true })
      } else if (!dropBotMemoryFact(disk, hold.fact).dropped) {
        draft.forgetting.current.set(change, null)
        close()
      }
    }
  })
  // Another read may supersede Forget's refresh, or the removal may already be on screen.
  useLayoutEffect(() => reconcile(), [disk, revision])
  return { ...draft, matches, refreshed, editOnClose }
}
