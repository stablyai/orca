import {
  projectNativeChatPastedText,
  settleNativeChatPastedText
} from '../paste/native-chat-composer-pasted-text-references'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  isBrowserAttachmentFileToken,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import { readRuntimeFileBytes } from '@/runtime/files/reads/runtime-paged-file-read'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { stageNativeChatDraftFile } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  nativeChatPastedTextOperations,
  nativeChatPastedTextToken
} from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import { replaceImageReferences } from '#shared/native-chat/attachments/native-chat-image-reference'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { SentPrompt } from './prompt-history-storage'

async function readPaste(path: string): Promise<string | null> {
  if (isBrowserAttachmentFileToken(path)) {
    return (await readBrowserAttachmentFile(path)?.text()) ?? null
  }
  const read = await readRuntimeFileBytes(
    { target: { kind: 'local' }, filePath: path, access: userNamedFileAccess() },
    AGENT_SESSION_ATTACHMENT_MAX_BYTES
  )
  return read.kind === 'ok' ? new TextDecoder().decode(read.bytes) : null
}

/** The text of a prompt's long pastes; one that cannot be read keeps only its file. */
export async function readPastedTexts(
  files: NonNullable<NativeChatComposerDraft['pastedTextFiles']>
): Promise<Record<string, string>> {
  const texts = await Promise.all(
    Object.entries(files).map(async ([id, path]): Promise<[string, string][]> => {
      const text = await readPaste(path).catch(() => null)
      return text === null ? [] : [[id, text]]
    })
  )
  return Object.fromEntries(texts.flat())
}

/** Two boxes can take the same prompt at once, and a paste being saved is known by its id alone. */
export function withNewPasteIds(prompt: SentPrompt): SentPrompt {
  const { draft, pastedTexts = {} } = prompt
  if (Object.keys(pastedTexts).length === 0) {
    return prompt
  }
  const ids = Object.keys(pastedTexts).map((id) => [id, createNonSecureContextUuid()] as const)
  const renamed = (text: string): string =>
    ids.reduce((now, [id, next]) => now.replaceAll(id, next), text)
  return {
    ...prompt,
    draft: {
      ...draft,
      text: renamed(draft.text),
      // The document names its pastes too, and only counts while it matches the text.
      ...(draft.document ? { document: JSON.parse(renamed(JSON.stringify(draft.document))) } : {})
    },
    pastedTexts: Object.fromEntries(ids.map(([id, next]) => [next, pastedTexts[id]]))
  }
}

/** Shows each paste as saving, as when it was first pasted, until its text has a file again.
 *  `show` puts the draft in the box in between. */
export function restorePastedTexts(
  scopeKey: string,
  pastedTexts: Readonly<Record<string, string>>,
  show: () => void
): void {
  const pastes = Object.entries(pastedTexts)
  for (const [id, text] of pastes) {
    nativeChatPastedTextOperations.set(id, { scopeKey, text })
  }
  show()
  for (const [id, text] of pastes) {
    void window.api.ui.savePastedTextAsFile({ text }).then(
      (path) => {
        if (settleNativeChatPastedText(id, path)) {
          stageNativeChatDraftFile(scopeKey, path)
        }
      },
      // The box then marks the paste as not saved.
      () => settleNativeChatPastedText(id)
    )
  }
}

/** The prompt as plain text, pastes written out; blank when it was images alone. */
export function sentPromptText({ draft, pastedTexts = {} }: SentPrompt): string {
  const written = Object.entries(pastedTexts).reduce(
    (text, [id, paste]) => text.replaceAll(nativeChatPastedTextToken(id), () => paste),
    replaceImageReferences(draft.text, () => '')
  )
  return projectNativeChatPastedText(written, draft.pastedTextFiles).trim()
}
