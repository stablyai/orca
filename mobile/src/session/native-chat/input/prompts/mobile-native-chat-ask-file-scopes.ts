import {
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestinationScopes
} from '../../composer/drafts/mobile-native-chat-draft-inputs'

const PREFIX = 'question-files:'

/** Where one question's files stay: `scope` names its prompt occurrence. */
export function mobileNativeChatAskFilesKey(scope: string, question: string | number): string {
  return `${PREFIX}${scope}:${question}`
}

/** Drops the files of each prompt whose scope starts with `prefix`, where `over` says so of the rest. */
export function retireMobileNativeChatAskFilesUnder(
  prefix: string,
  over: (rest: string) => boolean
): void {
  const start = `${PREFIX}${prefix}`
  for (const key of mobileNativeChatDraftDestinationScopes()) {
    if (key.startsWith(start) && over(key.slice(start.length, key.lastIndexOf(':')))) {
      closeMobileNativeChatEditInputs(key)
    }
  }
}
