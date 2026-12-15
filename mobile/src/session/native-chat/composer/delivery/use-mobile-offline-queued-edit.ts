import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  beginMobileNativeChatOfflineEdit,
  finishMobileNativeChatOfflineEdit,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import type { MobileQueuedMessageInlineEditor } from '../../input/queued-messages/mobile-queued-message-edit-draft'

type Edit = { scope: string; key: string; messageId: string; text: string; origin: string | null }

const leadingToken = (text: string): string => text.split(/\s/, 1)[0]

function closeOfflineEdit(
  edit: Edit,
  body?: Parameters<typeof finishMobileNativeChatOfflineEdit>[2]
): boolean {
  const saved = finishMobileNativeChatOfflineEdit(edit.scope, edit.key, body)
  closeMobileNativeChatEditInputs(edit.key)
  return saved
}

export function useMobileOfflineQueuedEdit(
  scope: string | null,
  sends: readonly MobileNativeChatOfflineSend[]
): {
  begin: (id: string) => Promise<boolean>
  editor: MobileQueuedMessageInlineEditor | undefined
} {
  const active = useRef<Edit | null>(null)
  const liveScope = useRef<string | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const queued =
    edit && edit.scope === scope ? sends.find((send) => send.editKey === edit.key) : undefined
  const inputs = useMobileNativeChatDraftInputs(queued ? (edit?.key ?? null) : null)

  useLayoutEffect(() => {
    liveScope.current = scope
    return () => {
      liveScope.current = null
      const current = active.current
      active.current = null
      if (current) {
        closeOfflineEdit(current)
      }
    }
  }, [scope])
  useEffect(() => {
    if (edit && !queued && active.current?.key === edit.key) {
      closeOfflineEdit(active.current)
      active.current = null
    }
  }, [edit, queued])

  const begin = async (id: string): Promise<boolean> => {
    if (!scope || scope !== liveScope.current || active.current) {
      return false
    }
    const key = `queued-edit:${createNonSecureContextUuid()}`
    const send = beginMobileNativeChatOfflineEdit(scope, id, key)
    if (!send) {
      return false
    }
    const next = { scope, key, messageId: id, text: send.text, origin: send.skillOrigin }
    active.current = next
    updateMobileNativeChatDraftInputs(key, () => ({
      images: send.images,
      files: send.files,
      skills: send.skills
    }))
    setEdit(next)
    return true
  }
  if (!edit || !queued) {
    return { begin, editor: undefined }
  }
  const change = (text: string) => {
    if (active.current?.key === edit.key) {
      // Like the composer, an origin that stops leading the text stops counting.
      const { origin } = active.current
      active.current = {
        ...active.current,
        text,
        origin: leadingToken(text) === origin ? origin : null
      }
      setEdit(active.current)
    }
  }
  const cancel = () => {
    if (active.current?.key === edit.key) {
      active.current = null
      closeOfflineEdit(edit)
      setEdit(null)
    }
  }
  const canSave = (text: string, draft: typeof inputs) =>
    (draft.pending ?? 0) === 0 &&
    draft.files.every(({ path }) => path !== null) &&
    Boolean(text.trim() || draft.images.length || draft.files.length)

  return {
    begin,
    editor: {
      messageId: edit.messageId,
      scopeKey: edit.key,
      client: null,
      sessionId: null,
      agent: queued.targetSelection?.agent,
      imagesCapable: true,
      text: edit.text,
      saving: false,
      canSave: canSave(edit.text, inputs),
      change,
      cancel,
      insertDictation: (insert) => {
        const current = active.current
        if (current?.key !== edit.key) {
          return false
        }
        change(insert(current.text))
        return true
      },
      save: async () => {
        const current = active.current
        const draft = readMobileNativeChatDraftInputs(edit.key)
        if (current?.key !== edit.key || !canSave(current.text, draft)) {
          return false
        }
        active.current = null
        setEdit(null)
        return closeOfflineEdit(current, {
          text: current.text,
          images: draft.images,
          files: draft.files,
          skills: draft.skills,
          skillOrigin: leadingToken(current.text) === current.origin ? current.origin : null
        })
      },
      pickSkill: (token) => {
        if (active.current?.key === edit.key) {
          active.current = { ...active.current, origin: token }
          setEdit(active.current)
        }
      },
      removeImage: (id) => {
        if (active.current?.key === edit.key) {
          updateMobileNativeChatDraftInputs(edit.key, (current) => ({
            ...current,
            images: current.images.filter((image) => image.id !== id)
          }))
        }
      }
    }
  }
}
