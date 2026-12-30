import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import {
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  beginMobileNativeChatOfflineEdit,
  finishMobileNativeChatOfflineEdit,
  removeMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import type { MobileQueuedMessageInlineEditor } from '../../input/queued-messages/mobile-queued-message-edit-draft'

type Edit = {
  scope: string
  // Follows the message when its chat moves to another tab.
  destination: MobileNativeChatDraftDestination
  key: string
  messageId: string
  text: string
  origin: string | null
}

const leadingToken = (text: string): string => text.split(/\s/, 1)[0]

type EditInputs = ReturnType<typeof readMobileNativeChatDraftInputs>

const canSave = (draft: EditInputs): boolean =>
  (draft.pending ?? 0) === 0 && draft.files.every(({ path }) => path !== null)

const isEmpty = (text: string, draft: EditInputs): boolean =>
  !text.trim() && draft.images.length + draft.files.length === 0

/** The card's new body, or undefined while it can't be saved yet. `leaving` keeps what is
 *  finished (an upload still going is dropped) so the edit, not the original, is what sends. */
function editBody(
  edit: Edit,
  leaving = false
): Parameters<typeof finishMobileNativeChatOfflineEdit>[2] {
  const draft = readMobileNativeChatDraftInputs(edit.key)
  const kept = leaving
    ? { ...draft, pending: 0, files: draft.files.filter(({ path }) => path !== null) }
    : draft
  if (!canSave(kept) || isEmpty(edit.text, kept)) {
    return undefined
  }
  const { images, files, skills } = kept
  const skillOrigin = leadingToken(edit.text) === edit.origin ? edit.origin : null
  return { text: edit.text, images, files, skills, skillOrigin }
}

function closeOfflineEdit(
  edit: Edit,
  outcome: 'cancel' | 'leave' | 'save',
  body?: Parameters<typeof finishMobileNativeChatOfflineEdit>[2]
): boolean {
  const saved = finishMobileNativeChatOfflineEdit(edit.destination.scope, edit.key, body, outcome)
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
      // Leaving keeps a non-empty edit; an emptied one pauses the original.
      if (current) {
        closeOfflineEdit(current, 'leave', editBody(current, true))
      }
    }
  }, [scope])
  useEffect(() => {
    if (edit && !queued && active.current?.key === edit.key) {
      const current = active.current
      active.current = null
      // Message left this tab (gone or reopened elsewhere); keep or pause on leave.
      closeOfflineEdit(current, 'leave', editBody(current, true))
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
    const next = {
      scope,
      destination: mobileNativeChatDraftDestination(scope),
      key,
      messageId: id,
      text: send.text,
      origin: send.skillOrigin
    }
    active.current = next
    updateMobileNativeChatDraftInputs(key, () => ({
      images: send.images,
      files: send.files,
      skills: send.skills,
      annotations: []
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
      closeOfflineEdit(edit, 'cancel')
      setEdit(null)
    }
  }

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
      canSave: canSave(inputs),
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
        if (current?.key === edit.key && canSave(draft) && isEmpty(current.text, draft)) {
          active.current = null
          setEdit(null)
          removeMobileNativeChatOfflineSends(current.destination.scope, [current.messageId])
          closeMobileNativeChatEditInputs(current.key)
          return true
        }
        const body = current?.key === edit.key ? editBody(current) : undefined
        if (!current || !body) {
          return false
        }
        active.current = null
        setEdit(null)
        return closeOfflineEdit(current, 'save', body)
      },
      pickSkill: (token) => {
        if (active.current?.key === edit.key) {
          active.current = { ...active.current, origin: token }
          setEdit(active.current)
        }
      },
      removeImage: (id) => {
        const current = active.current
        if (current?.key !== edit.key) {
          return
        }
        const images = readMobileNativeChatDraftInputs(edit.key).images
        const kept = images.filter((image) => image.id !== id)
        if (kept.length === images.length) {
          return
        }
        change(
          queuedEditTextForKeptImages(
            current.text,
            images.map(({ id }) => id),
            kept.map(({ id }) => id)
          )
        )
        updateMobileNativeChatDraftInputs(edit.key, (inputs) => ({ ...inputs, images: kept }))
      }
    }
  }
}
