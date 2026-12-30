import {
  settlePendingImageReferences,
  takePendingImageWithReferences
} from '../../composer/editor/native-chat-composer-image-references'
import { settleNativeChatPendingAttachmentReferences } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import type { NativeChatPendingAttachmentOptions } from '../intake/native-chat-session-attachment-drop'
import type { NativeChatResolvedPathSink } from '../intake/use-native-chat-workspace-file-drop'
import type {
  NativeChatComposerInput,
  AttachmentInsertion
} from '../../composer/editor/native-chat-composer-input'

type PendingAttachmentPlacement = {
  scope: string
  attachmentScopeKey: string
  references: { id: string; path: string }[]
  options: NativeChatPendingAttachmentOptions | undefined
  serverOwned: boolean
  mounted: boolean
  input: () => NativeChatComposerInput | null
  attachResolvedPaths: NativeChatResolvedPathSink
}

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
    attach({
      scope,
      attachmentScopeKey,
      references,
      options,
      serverOwned,
      mounted,
      input,
      attachResolvedPaths
    }: PendingAttachmentPlacement) {
      const owned = references.reduce((any, { id }) => ownedIds.delete(id) || any, serverOwned)
      const apply = (insert: NativeChatPendingAttachmentOptions['insertReferences']) => {
        const result = settlePendingImageReferences(scope, input(), () =>
          settleNativeChatPendingAttachmentReferences(
            attachmentScopeKey,
            references,
            insert && mounted
              ? (kept) => {
                  const points = kept.flatMap(({ id }) => entries.get(id) ?? [])
                  if (
                    points.length
                      ? points.length !== kept.length || !input() || points.some((p) => !p.active())
                      : input()?.captureInsertion
                  ) {
                    return false
                  }
                  insert(
                    kept.map(({ path }) => path),
                    points,
                    options?.staged
                  )
                  kept.forEach(({ id }) => entries.delete(id))
                  return true
                }
              : undefined,
            options?.staged
          )
        )
        references.forEach(({ id }) => release(id))
        return result
      }
      if (options?.insertReferences !== undefined || !mounted) {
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
