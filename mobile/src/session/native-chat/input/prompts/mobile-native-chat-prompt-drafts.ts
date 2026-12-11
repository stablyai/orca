import type {
  MobileNativeChatAskDraft,
  MobileNativeChatAskDrafts
} from './use-mobile-native-chat-ask-answers'

// Held outside the cards so a card that remounts (chat to drawer and back) keeps a half-typed answer.
const MAX_KEPT = 20
const askAnswers = new Map<string, Record<string, MobileNativeChatAskDraft>>()
const declineWords = new Map<string, string>()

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
