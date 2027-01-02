import { createNonSecureContextUuid as createUuidV4 } from '#shared/identifiers/non-secure-context-uuid'
import { releaseBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { stageNativeChatDraftFile } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  nativeChatPastedTextLabel,
  nativeChatPastedTextOperations,
  nativeChatPastedTextToken
} from '@/store/native-chat/drafts/native-chat-pasted-text-reference'

import { useCallback } from 'react'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isNativeChatLongPaste } from '#shared/native-chat/input/composer/native-chat-long-paste'
import { shouldCollapseNativeChatPasteToCard } from '#shared/native-chat/input/composer/native-chat-pasted-text-card'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import { linkedSelectionText } from './native-chat-pasted-links'
import { structuredAgentSessionBlocksTooLarge } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { imageReferencesToPromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  nativeChatAttachFailedNotice,
  nativeChatAttachmentOwnerChangedNotice
} from '../attachments/intake/native-chat-attachment-notices'
import {
  cachedNativeChatPasteUploadTarget,
  nativeChatPasteHostAsleep,
  prepareNativeChatSessionAttachmentUpload
} from '@/store/native-chat/attachments/native-chat-session-attachment-upload'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import { nativeChatAttachmentOwnerUnchanged } from '../attachments/uploads/native-chat-resolved-path-ownership'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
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
} from '#shared/text/prompt-hidden-characters'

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

export function useNativeChatPastedTextFile(args: {
  scopeKey: string
  /** Null: not a structured chat. Else the editor while it shows this scope. */
  scopeEditor: (() => NativeChatComposerInput | null) | null
  composerInput?: () => NativeChatComposerInput | null
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  insertTypedText: (text: string) => boolean
  setNotice: (notice: string | null, errorText?: string) => void
  longPasteThreshold?: number
}): (text: string) => boolean {
  const {
    scopeKey,
    scopeEditor,
    composerInput,
    resolveAttachmentOwner,
    insertTypedText,
    setNotice,
    longPasteThreshold
  } = args
  return useCallback(
    (pasted: string): boolean => {
      const input = scopeEditor?.()
      const activeInput = input ?? composerInput?.() ?? null
      const { text, removed } = stripHiddenPromptCharacters(
        pasted,
        // The draft is read for context only when the paste has something to judge.
        activeInput && mayHideCharacters(pasted)
          ? textAround(
              activeInput.value,
              activeInput.selectionStart ?? 0,
              activeInput.selectionEnd ?? 0
            )
          : undefined
      )
      // Said only once the text is in, so a refused paste that falls back elsewhere never counts twice.
      const landed = (inserted: boolean): boolean => {
        if (inserted) {
          reportNativeChatHiddenCharacters(scopeKey, removed)
        }
        return inserted
      }
      const tryCollapseToCard = (): boolean => {
        if (
          !activeInput ||
          activeInput.disabled ||
          !activeInput.insertCollapsedPaste ||
          !shouldCollapseNativeChatPasteToCard(text)
        ) {
          return false
        }
        const normalized = toLfPastedText(text)
        const { selectionStart, selectionEnd } = activeInput
        if (
          selectionStart !== null &&
          selectionEnd !== null &&
          selectionStart < selectionEnd &&
          linkedSelectionText(activeInput.value.slice(selectionStart, selectionEnd), normalized)
        ) {
          return false
        }
        activeInput.focus()
        activeInput.insertCollapsedPaste(normalized)
        return landed(true)
      }
      if (!scopeEditor || !input?.stagePastedText || input.disabled) {
        if (tryCollapseToCard()) {
          return true
        }
        return landed(insertTypedText(text))
      }
      const { value, selectionStart, selectionEnd } = input
      const normalized = toLfPastedText(text)
      const tooLarge = nativeChatDraftTooLarge(
        scopeKey,
        `${value.slice(0, selectionStart ?? 0)}${normalized}${value.slice(selectionEnd ?? 0)}`
      )
      const long = isNativeChatLongPaste(text, longPasteThreshold)
      const owner = resolveAttachmentOwner()
      const target =
        owner.kind === 'runtime-session' ? cachedNativeChatPasteUploadTarget(owner) : null
      const canAttach = owner.kind === 'local' || target !== null
      if (!tooLarge && (!long || !canAttach)) {
        if (tryCollapseToCard()) {
          return true
        }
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
      const fail = (notice: string) => {
        if (settleNativeChatPastedText(id)) {
          setNotice(notice)
        }
      }
      const save = async (): Promise<string> => {
        let uploadTarget = target
        if (owner.kind === 'runtime-session' && nativeChatPasteHostAsleep(owner.environmentId)) {
          const prepared = await prepareNativeChatSessionAttachmentUpload(owner, { wake: true })
          if (!prepared.ok) {
            throw new Error(prepared.notice)
          }
          uploadTarget = prepared.target
        }
        return window.api.ui.savePastedTextAsFile({
          text,
          ...(uploadTarget
            ? {
                runtimeEnvironmentId: uploadTarget.environmentId,
                agentSessionAttachment: uploadTarget
              }
            : {})
        })
      }
      void save().then(
        (path) => {
          const destinationScope = nativeChatPastedTextOperations.get(id)?.scopeKey
          if (nativeChatAttachmentOwnerUnchanged(owner, resolveAttachmentOwner())) {
            const retained = settleNativeChatPastedText(id, path)
            if (owner.kind === 'local' && owner.stagingScope) {
              if (retained && destinationScope) {
                stageNativeChatDraftFile(currentDraftScope(destinationScope), path)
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
      return true
    },
    [
      composerInput,
      insertTypedText,
      longPasteThreshold,
      resolveAttachmentOwner,
      scopeEditor,
      scopeKey,
      setNotice
    ]
  )
}
