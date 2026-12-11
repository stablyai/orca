import type {
  MobileNativeChatAskDraft,
  MobileNativeChatAskDrafts
} from './use-mobile-native-chat-ask-answers'

// Held outside the cards so a card that remounts (chat to drawer and back) keeps a half-typed answer.
const MAX_KEPT = 20
const askAnswers = new Map<string, Record<string, MobileNativeChatAskDraft>>()
const declineWords = new Map<string, string>()
const askSteps = new Map<string, number>()

function keep<T>(store: Map<string, T>, key: string, value: T): void {
  store.delete(key)
  store.set(key, value)
  if (store.size > MAX_KEPT) {
    store.delete(store.keys().next().value!)
  }
}

export function promptAskDrafts(key: string): MobileNativeChatAskDrafts {
  return { saved: askAnswers.get(key), onChange: (answers) => keep(askAnswers, key, answers) }
}

export function readPromptDeclineWords(key: string): string {
  return declineWords.get(key) ?? ''
}

export function savePromptDeclineWords(key: string, words: string): void {
  if (words === '') {
    declineWords.delete(key)
  } else {
    keep(declineWords, key, words)
  }
}

export function readPromptStep(key: string): number {
  return askSteps.get(key) ?? 0
}

export function savePromptStep(key: string, step: number): void {
  if (step === 0) {
    askSteps.delete(key)
  } else {
    keep(askSteps, key, step)
  }
}
