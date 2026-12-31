import type { MobileNativeChatSavedDraft } from './mobile-native-chat-saved-drafts'

// Legacy saves predate the privacy bit and contain block quotes in the rendered body.
function historyPolicy(value: Record<string, unknown>, text: string) {
  if (typeof value.omitFromHistory === 'boolean') {
    return { omitFromHistory: value.omitFromHistory }
  }
  let quoted = false
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start)
    if (end === -1) {
      break
    }
    if (quoted && start === end && end + 1 < text.length && /\S/.test(text[end + 1])) {
      return { omitFromHistory: true }
    }
    quoted = text.startsWith('> ', start) || (quoted && text[start] === '>')
    start = end + 1
  }
  return {}
}

export function parseBody(value: Record<string, unknown>) {
  if (typeof value.privateSuffix === 'string') {
    const prefix = typeof value.text === 'string' ? value.text : ''
    const submittedNotes = Array.isArray(value.submittedNotes)
      ? value.submittedNotes.flatMap((note) =>
          note &&
          typeof note.id === 'string' &&
          typeof note.updatedAt === 'number' &&
          Number.isFinite(note.updatedAt)
            ? [{ id: note.id, updatedAt: note.updatedAt }]
            : []
        )
      : []
    return {
      text: prefix + value.privateSuffix,
      omitFromHistory: true,
      ...(submittedNotes.length ? { submittedNotes } : {})
    }
  }
  return typeof value.text === 'string'
    ? { text: value.text, ...historyPolicy(value, value.text) }
    : null
}

// Older clients resubmit 'text' to shared history. Only expose separately captured composer prose.
export function storedDraft(draft: MobileNativeChatSavedDraft) {
  return {
    ...draft,
    ...(draft.omitFromHistory ? { text: '', privateSuffix: draft.text } : {}),
    inFlight: draft.inFlight.map(({ legacyText, ...send }) => {
      if (!send.omitFromHistory) {
        return send
      }
      const text = legacyText && send.text.startsWith(legacyText) ? legacyText : undefined
      return { ...send, text, privateSuffix: send.text.slice(text?.length ?? 0) }
    }),
    queued: draft.queued?.map((send) =>
      send.omitFromHistory ? { ...send, text: undefined, privateSuffix: send.text } : send
    )
  }
}

export function hasPrivateBody(draft: MobileNativeChatSavedDraft): boolean {
  return !!(
    draft.omitFromHistory ||
    draft.inFlight.some((send) => send.omitFromHistory) ||
    draft.queued?.some((send) => send.submittedNotes?.length || send.omitFromHistory)
  )
}

export function draftsNeedAnnotationLoad(drafts: Iterable<MobileNativeChatSavedDraft>): boolean {
  for (const draft of drafts) {
    if (
      draft.inFlight.some((send) => send.omitFromHistory) ||
      draft.queued?.some((send) => send.submittedNotes?.length)
    ) {
      return true
    }
  }
  return false
}
