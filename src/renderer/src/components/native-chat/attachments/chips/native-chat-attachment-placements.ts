import {
  settlePendingImageReferences,
  takePendingImageWithReferences
} from '../../composer/editor/native-chat-composer-image-references'
import { settleNativeChatPendingAttachmentReferences } from './native-chat-pending-attachment-cache'
import type { NativeChatPendingAttachmentOptions } from '../intake/native-chat-session-attachment-drop'
import type { NativeChatResolvedPathSink } from '../intake/use-native-chat-workspace-file-drop'
import type {
  NativeChatComposerInput,
  AttachmentInsertion
} from '../../composer/editor/native-chat-composer-input'
export function createAttachmentPlacements() {
  const entries = new Map<string, AttachmentInsertion>()
  const ownedIds = new Set<string>()
  function release(id: string) {
    entries.get(id)?.dispose()
    entries.delete(id)
  }
  return {
    owned: ownedIds,
    release,
    clear() {
      entries.forEach((entry) => entry.dispose())
      entries.clear()
    },
    begin(
      id: string,
      serverOwned: boolean,
      input: NativeChatComposerInput | null,
      gesture?: AttachmentInsertion
    ) {
      if (serverOwned) {
        ownedIds.add(id)
      }
      const entry = gesture ? gesture.reserve() : input?.captureInsertion?.()
      if (entry) {
        entries.set(id, entry)
      }
      return entry
    },
    attach(
      scope: string,
      attachmentScopeKey: string,
      references: { id: string; path: string }[],
      options: NativeChatPendingAttachmentOptions | undefined,
      owned: boolean,
      input: () => NativeChatComposerInput | null,
      attachResolvedPaths: NativeChatResolvedPathSink
    ) {
      const apply = (insert: NativeChatPendingAttachmentOptions['insertReferences']) => {
        const result = settlePendingImageReferences(scope, input(), () =>
          settleNativeChatPendingAttachmentReferences(
            attachmentScopeKey,
            references,
            insert && input() && references.every(({ id }) => entries.get(id)?.active() !== false)
              ? (kept) => {
                  const points = kept.flatMap(({ id }) => entries.get(id) ?? [])
                  insert(
                    kept.map(({ path }) => path),
                    points
                  )
                  kept.forEach(({ id }) => entries.delete(id))
                }
              : undefined
          )
        )
        references.forEach(({ id }) => release(id))
        return result
      }
      if (options?.insertReferences !== undefined || !input() || input()?.disabled) {
        return apply(options?.insertReferences)
      }
      let retained = true
      attachResolvedPaths(
        references.map(({ path }) => path),
        null,
        {
          ...options,
          focus: false,
          ...(owned ? { targetOwnerIsCurrent: () => true } : {}),
          operation: {
            apply: (insert) => (retained = apply(insert)),
            cancel: () =>
              references.forEach(({ id }) => {
                release(id)
                takePendingImageWithReferences(scope, input(), id)
              })
          }
        }
      )
      return retained
    }
  }
}
