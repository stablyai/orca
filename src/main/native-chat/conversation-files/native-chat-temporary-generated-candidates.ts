import { temporaryGitCheckouts } from './native-chat-temporary-checkouts.ts'
import { temporaryGeneratedOutputs } from './native-chat-temporary-generated-outputs.ts'
import { temporaryEntryKeptBy, temporaryScanBudget } from './native-chat-temporary-entry-state.ts'
import type {
  ChatTemporaryEntry,
  ChatTemporaryOptions
} from './native-chat-temporary-scan-options.ts'

export async function* scanTemporaryGeneratedCandidates(
  folder: string,
  key: string,
  options: ChatTemporaryOptions,
  isStopped: () => boolean
): AsyncGenerator<ChatTemporaryEntry> {
  const budget = () => temporaryScanBudget(isStopped, options.signal, options.onIncomplete)
  const cursor = options.checkoutCursor?.get(key) ?? { pending: [], ready: [] }
  options.checkoutCursor?.set(key, cursor)
  const stopped = (): boolean =>
    isStopped() || options.stopSelecting?.() === true || options.signal?.aborted === true
  const cutoff = (options.now ?? Date.now()) - (options.retentionMs ?? 0)
  do {
    if (stopped()) {
      options.onIncomplete?.()
      return
    }
    if (cursor.ready.length === 0) {
      try {
        for await (const path of temporaryGitCheckouts(folder, budget(), cursor)) {
          cursor.ready.push(path)
          if (cursor.ready.length >= 32) {
            break
          }
        }
      } catch {
        options.onIncomplete?.()
      }
    }
    while (cursor.ready.length) {
      if (stopped()) {
        options.onIncomplete?.()
        return
      }
      const checkout = cursor.ready[0]
      try {
        const outputs = await temporaryGeneratedOutputs(
          checkout,
          budget(),
          async (repo, output) => {
            const active = await options.canRemoveGeneratedOutput?.(key, repo, output)
            if (active == null) {
              options.onIncomplete?.()
            }
            return active === true && (await options.isGeneratedOutput?.(repo, output)) === true
          }
        )
        for (const output of outputs) {
          if (stopped()) {
            options.onIncomplete?.()
            return
          }
          try {
            if (
              (await temporaryEntryKeptBy(output.path, cutoff, budget(), false, {
                generatedOutput: true
              })) === null
            ) {
              yield { ...output, sessionKey: key, reason: 'generated-output' }
            }
          } catch {
            options.onIncomplete?.()
          }
        }
      } catch {
        options.onIncomplete?.()
      }
      cursor.ready.shift()
    }
  } while (cursor.pending.length)
}
