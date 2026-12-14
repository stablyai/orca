import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { stageNativeChatDraftFile } from '../drafts/native-chat-draft-attachment-staging'
import {
  nativeChatPastedTextLabel,
  nativeChatPastedTextOperations,
  nativeChatPastedTextToken
} from './native-chat-pasted-text-reference'

import { useCallback } from 'react'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isNativeChatLongPaste } from '../../../../../shared/native-chat/input/composer/native-chat-long-paste'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { structuredAgentSessionSendBody } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { imageReferencesToPromptMarkers } from '../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  nativeChatAttachFailedNotice,
  nativeChatAttachmentOwnerChangedNotice
} from '../attachments/intake/native-chat-attachment-notices'
import { cachedNativeChatPasteUploadTarget } from '../attachments/uploads/native-chat-session-attachment-upload'
import type { NativeChatAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { nativeChatAttachmentOwnerUnchanged } from '../attachments/uploads/native-chat-resolved-path-ownership'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { readNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { nativeChatImageRowIds } from '../composer/editor/native-chat-composer-image-references'
import {
  resolveNativeChatPastedText,
  settleNativeChatPastedText
} from './native-chat-composer-pasted-text-references'
import { reportNativeChatHiddenCharacters } from '../composer/controls/native-chat-hidden-characters'
import {
  mayHideCharacters,
  stripHiddenPromptCharacters,
  textAround
} from '../../../../../shared/text/prompt-hidden-characters'

function pastedTextTooLargeNotice(): string {
  return translate(
    'components.native-chat.composer.pastedTextTooLarge',
    'This paste would put your message over the 256 KB limit for one message. Shorten it, then paste again.'
  )
}

function nativeChatDraftTooLarge(scopeKey: string, text: string): boolean {
  const prompt = imageReferencesToPromptMarkers(
    resolveNativeChatPastedText(scopeKey, text),
    nativeChatImageRowIds(scopeKey)
  )
  const images = readNativeChatComposerDraft(scopeKey).images
  const body = structuredAgentSessionSendBody(
    prompt,
    images.map(({ path }) => ({ path, previewUri: '' }))
  )
  return structuredAgentSessionBlocksTooLarge(body.blocks)
}

/** A `title` saves the text as a file named after it whatever its length, e.g. an attached chat transcript. */
export type NativeChatTextFileOptions = { title?: string }

type NativeChatTextFileArgs = {
  scopeKey: string
  /** Null: not a structured chat. Else the editor while it shows this scope. */
  scopeEditor: (() => NativeChatComposerInput | null) | null
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  insertTypedText: (text: string) => boolean
  setNotice: (notice: string | null, errorText?: string) => void
  longPasteThreshold?: number
}

/** Saves text staged under `id` as a file and settles its pill; a failure leaves the pill unsaved. */
function saveNativeChatTextFile({
  id,
  text,
  title,
  owner,
  target,
  resolveAttachmentOwner,
  setNotice
}: {
  id: string
  text: string
  title: string | undefined
  owner: NativeChatAttachmentOwner
  target: ReturnType<typeof cachedNativeChatPasteUploadTarget>
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  setNotice: (notice: string | null) => void
}): void {
  const fail = (notice: string) => {
    if (settleNativeChatPastedText(id)) {
      setNotice(notice)
    }
  }
  void window.api.ui
    .savePastedTextAsFile({
      text,
      ...(title ? { title } : {}),
      ...(target
        ? { runtimeEnvironmentId: target.environmentId, agentSessionAttachment: target }
        : {})
    })
    .then(
      (path) => {
        const destinationScope = nativeChatPastedTextOperations.get(id)?.scopeKey
        if (nativeChatAttachmentOwnerUnchanged(owner, resolveAttachmentOwner())) {
          const retained = settleNativeChatPastedText(id, path)
          if (owner.kind === 'local' && owner.stagingScope) {
            if (retained && destinationScope) {
              stageNativeChatDraftFile(destinationScope, path)
            } else {
              releaseBrowserAttachmentFiles([path])
            }
          }
        } else {
          releaseBrowserAttachmentFiles([path])
          fail(nativeChatAttachmentOwnerChangedNotice())
        }
      },
      (error) =>
        fail(
          nativeChatAttachFailedNotice(
            [nativeChatPastedTextLabel()],
            extractIpcErrorMessage(error, '')
          )
        )
    )
}

export function useNativeChatPastedTextFile(
  args: NativeChatTextFileArgs
): (text: string, options?: NativeChatTextFileOptions) => boolean {
  const {
    scopeKey,
    scopeEditor,
    resolveAttachmentOwner,
    insertTypedText,
    setNotice,
    longPasteThreshold
  } = args
  return useCallback(
    (pasted: string, options?: NativeChatTextFileOptions): boolean => {
      const input = scopeEditor?.()
      const { text, removed } = stripHiddenPromptCharacters(
        pasted,
        // The draft is read for context only when the paste has something to judge.
        input && mayHideCharacters(pasted)
          ? textAround(input.value, input.selectionStart ?? 0, input.selectionEnd ?? 0)
          : undefined
      )
      // Said only once the text is in, so a refused paste that falls back elsewhere never counts twice.
      const landed = (inserted: boolean): boolean => {
        if (inserted) {
          reportNativeChatHiddenCharacters(scopeKey, removed)
        }
        return inserted
      }
      if (!scopeEditor || !input?.stagePastedText || input.disabled) {
        return landed(insertTypedText(text))
      }
      const { value, selectionStart, selectionEnd } = input
      const tooLarge = nativeChatDraftTooLarge(
        scopeKey,
        `${value.slice(0, selectionStart ?? 0)}${text}${value.slice(selectionEnd ?? 0)}`
      )
      const title = options?.title?.trim() || undefined
      const long = title !== undefined || isNativeChatLongPaste(text, longPasteThreshold)
      const owner = resolveAttachmentOwner()
      const target =
        owner.kind === 'runtime-session' ? cachedNativeChatPasteUploadTarget(owner) : null
      const canAttach = owner.kind === 'local' || target !== null
      if (!tooLarge && (!long || !canAttach)) {
        return landed(insertTypedText(text))
      }
      if (!canAttach) {
        setNotice(pastedTextTooLargeNotice())
        return true
      }
      input.focus()
      const id = createUuidV4()
      nativeChatPastedTextOperations.set(id, { scopeKey, text })
      input.stagePastedText(nativeChatPastedTextToken(id))
      landed(true)
      saveNativeChatTextFile({ id, text, title, owner, target, resolveAttachmentOwner, setNotice })
      return true
    },
    [insertTypedText, longPasteThreshold, resolveAttachmentOwner, scopeEditor, scopeKey, setNotice]
  )
}

/** Attaches text that is still being prepared as a file named `title`. Its pill goes in at once, so
 *  a send waits for it as for a paste being saved. False when this composer can't hold one. */
export function useNativeChatPendingTextFile(
  args: Pick<
    NativeChatTextFileArgs,
    'scopeKey' | 'scopeEditor' | 'resolveAttachmentOwner' | 'setNotice'
  >
): (title: string, load: Promise<string | null>) => boolean {
  const { scopeKey, scopeEditor, resolveAttachmentOwner, setNotice } = args
  return useCallback(
    (title: string, load: Promise<string | null>): boolean => {
      const input = scopeEditor?.()
      if (!input?.stagePastedText || input.disabled) {
        return false
      }
      const owner = resolveAttachmentOwner()
      const target =
        owner.kind === 'runtime-session' ? cachedNativeChatPasteUploadTarget(owner) : null
      if (owner.kind !== 'local' && target === null) {
        return false
      }
      input.focus()
      const id = createUuidV4()
      nativeChatPastedTextOperations.set(id, { scopeKey, text: '' })
      input.stagePastedText(nativeChatPastedTextToken(id))
      void load.then((loaded) => {
        const operation = nativeChatPastedTextOperations.get(id)
        if (!operation) {
          return
        }
        if (loaded === null) {
          if (settleNativeChatPastedText(id)) {
            setNotice(nativeChatAttachFailedNotice([title], ''))
          }
          return
        }
        const { text, removed } = stripHiddenPromptCharacters(loaded)
        operation.text = text
        reportNativeChatHiddenCharacters(scopeKey, removed)
        saveNativeChatTextFile({
          id,
          text,
          title,
          owner,
          target,
          resolveAttachmentOwner,
          setNotice
        })
      })
      return true
    },
    [resolveAttachmentOwner, scopeEditor, scopeKey, setNotice]
  )
}
