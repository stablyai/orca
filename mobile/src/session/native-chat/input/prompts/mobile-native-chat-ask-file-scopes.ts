import type { PendingNativeChatImage } from '../../composer/attachments/mobile-native-chat-image-attachment'
import {
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestinationScopes,
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'

const PREFIX = 'question-files:'

/** Where one question's files stay: `scope` names its prompt occurrence. */
export function mobileNativeChatAskFilesKey(scope: string, question: string | number): string {
  return `${PREFIX}${scope}:${question}`
}

/** The images of each question whose scope starts with `prefix`. */
export function mobileNativeChatAskImagesUnder(prefix: string): PendingNativeChatImage[] {
  return mobileNativeChatDraftInputScopes().flatMap((key) =>
    key.startsWith(`${PREFIX}${prefix}`) ? [...readMobileNativeChatDraftInputs(key).images] : []
  )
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
