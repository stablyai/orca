import { load, records } from './native-chat-composer-draft-memory'

/** False while a saved draft could still be missing from memory, so its absence proves nothing. */
export function areNativeChatComposerDraftsLoaded(): boolean {
  return load.hydrated && !load.gaveUp
}

export function listNativeChatComposerDraftScopes(prefix: string): string[] {
  return [...records.keys()].filter((scope) => scope.startsWith(prefix))
}
