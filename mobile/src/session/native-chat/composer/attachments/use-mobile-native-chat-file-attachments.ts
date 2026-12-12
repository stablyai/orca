import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  useMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { useCallback } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMediaPicker } from '../../../../platform/media-picking/media-picker'
import type {
  MobilePickedFileSource,
  PickedMobileFile
} from '../../../../platform/media-picking/media-picker-contract'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionPastedTextName
} from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { translate } from '../../../../i18n/mobile-i18n'
import { uploadMobileAgentSessionAttachmentBytes } from '../../../../files/attachments/mobile-agent-session-attachment-upload'
import { agentReadablePickedFile } from '../../../../files/attachments/mobile-agent-picked-file'
import {
  uploadPickedNativeChatFiles,
  type PendingNativeChatFile
} from './mobile-native-chat-file-attachment'

type ShowToast = (message: string, durationMs?: number) => void

export type MobileNativeChatFileAttachments = {
  readonly files: readonly PendingNativeChatFile[]
  readonly attachFiles: (from?: MobilePickedFileSource) => Promise<void>
  /** Stores a long paste as a "Pasted text" file, as desktop does; null when no upload can start. */
  readonly attachPastedText: ((text: string) => Promise<void>) | null
  // Drop only files removed or carried by this send; attachments added while sending must survive.
  readonly removeFiles: (
    ids: readonly string[],
    destination?: MobileNativeChatDraftDestination
  ) => void
}

export function useMobileNativeChatFileAttachments(args: {
  client: RpcClient | null
  sessionId: string | null
  scopeKey: string | null
  enabled: boolean
  showToast: ShowToast
  /** False once the draft holds all it can send: the pick stops before reading more. */
  admits?: () => boolean
}): MobileNativeChatFileAttachments {
  const { client, sessionId, scopeKey, enabled, showToast, admits } = args

  const picker = useMediaPicker()
  const files = useMobileNativeChatDraftInputs(scopeKey, 'files')

  const updateScope = useCallback(
    (
      scope: string | MobileNativeChatDraftDestination,
      next: (current: readonly PendingNativeChatFile[]) => readonly PendingNativeChatFile[]
    ) =>
      updateMobileNativeChatDraftInputs(scope, (current) => ({
        ...current,
        files: next(current.files)
      })),
    []
  )

  const attach = useCallback(
    async (picked: () => AsyncIterable<PickedMobileFile>): Promise<void> => {
      const scope = scopeKey
      if (!client || !sessionId || !scope || !enabled) {
        return
      }
      const destination = mobileNativeChatDraftDestination(scope)
      updateMobileNativeChatDraftInputs(destination, (current) => ({
        ...current,
        pending: (current.pending ?? 0) + 1
      }))
      try {
        await uploadPickedNativeChatFiles({
          canContinue: () => destination.active && admits?.() !== false,
          picked: picked(),
          upload: async (picked) => {
            const file = await agentReadablePickedFile(picked)
            return uploadMobileAgentSessionAttachmentBytes(client, {
              sessionId,
              name: file.name,
              byteLength: file.byteLength,
              bytes: file.readBytes()
            })
          },
          nextId: createUuidV4,
          onPicked: (file) => updateScope(destination, (current) => [...current, file]),
          onStored: (id, stored) =>
            updateScope(destination, (current) =>
              current.map((file) =>
                file.id === id ? { ...file, name: stored.name, path: stored.path } : file
              )
            ),
          onFailed: (id) =>
            updateScope(destination, (current) => current.filter((file) => file.id !== id)),
          onError: (message) => {
            if (destination.active) {
              showToast(message)
            }
          }
        })
      } finally {
        updateMobileNativeChatDraftInputs(destination, (current) => ({
          ...current,
          pending: Math.max(0, (current.pending ?? 0) - 1)
        }))
      }
    },
    [admits, client, enabled, scopeKey, sessionId, showToast, updateScope]
  )
  const attachFiles = useCallback(
    (from?: MobilePickedFileSource) => attach(() => picker.pickFiles(from)),
    [attach, picker]
  )
  const attachPastedText = useCallback(
    async (text: string) => {
      const bytes = new TextEncoder().encode(text)
      // Only picked files stream up to the upload ceiling; a paste keeps the in-memory one.
      if (bytes.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        showToast(
          translate(
            'session.nativeChatFileAttachments.pastedTextTooLarge',
            'This paste is over {{max}} MB, so it cannot be attached',
            { max: AGENT_SESSION_ATTACHMENT_MAX_BYTES / (1024 * 1024) }
          )
        )
        return
      }
      await attach(async function* () {
        yield {
          name: agentSessionPastedTextName(Date.now(), createUuidV4()),
          mime: 'text/plain',
          byteLength: bytes.byteLength,
          readBytes: async function* () {
            yield bytes
          }
        }
      })
    },
    [attach, showToast]
  )

  const removeFiles = useCallback(
    (ids: readonly string[], destination?: MobileNativeChatDraftDestination) => {
      const target = destination ?? scopeKey
      if (target) {
        const removed = new Set(ids)
        updateScope(target, (current) => current.filter((file) => !removed.has(file.id)))
      }
    },
    [scopeKey, updateScope]
  )

  const canAttach = Boolean(client && sessionId && scopeKey && enabled)
  return {
    files,
    attachFiles,
    attachPastedText: canAttach ? attachPastedText : null,
    removeFiles
  }
}
