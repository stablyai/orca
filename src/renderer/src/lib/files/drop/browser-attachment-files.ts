import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { nativeChatTextReferences } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

// Browser Files lack paths; use claim tokens ending in the filename so path-based chips still display basename correctly.
const TOKEN_PREFIX = 'orca-browser-file:'

const heldFiles = new Map<string, File>()

/** A claim token stands only for bytes held in this renderer; it must never reach a host as text or a path. */
export function isBrowserAttachmentToken(path: string): boolean {
  return path.startsWith(TOKEN_PREFIX)
}

/** The file name a token was made for: the part after its id. */
export function browserAttachmentTokenName(token: string): string {
  return token.slice(token.indexOf('/', TOKEN_PREFIX.length) + 1)
}

/**
 * Tokens a submission carries, by position: image chips from attachments, references from text (quoted or
 * not). A reference too long to read as a file path still counts: one is never let through as plain text.
 */
export function browserAttachmentTokensIn(input: {
  text: string
  attachments?: readonly { path: string }[]
}): { images: string[]; references: string[] } {
  const images = (input.attachments ?? []).map(({ path }) => path).filter(isBrowserAttachmentToken)
  const references = new Set<string>()
  for (const { path } of nativeChatTextReferences(input.text)) {
    if (isBrowserAttachmentToken(path)) {
      references.add(path)
    }
  }
  return { images: [...new Set(images)], references: [...references] }
}

/** Tokens left in an outgoing body: image-ref paths and text references. Empty for every valid send. */
export function browserAttachmentTokensInBody(body: {
  blocks: readonly { type: string; text?: unknown; path?: unknown }[]
}): { images: string[]; references: string[] } {
  const text: string[] = []
  const attachments: { path: string }[] = []
  for (const block of body.blocks) {
    if (block.type === 'text' && typeof block.text === 'string') {
      text.push(block.text)
    } else if (block.type === 'image-ref' && typeof block.path === 'string') {
      attachments.push({ path: block.path })
    }
  }
  return browserAttachmentTokensIn({ text: text.join('\n'), attachments })
}

export function holdBrowserAttachmentFiles(files: readonly File[]): string[] {
  return files.map((file) => {
    const token = `${TOKEN_PREFIX}${createNonSecureContextUuid()}/${file.name}`
    heldFiles.set(token, file)
    return token
  })
}

export function takeBrowserAttachmentFile(token: string): File | null {
  const file = heldFiles.get(token) ?? null
  heldFiles.delete(token)
  return file
}

export function readBrowserAttachmentFile(token: string): File | null {
  return heldFiles.get(token) ?? null
}

/** Releases whatever an attach left unclaimed (refused, abandoned, failed); other paths are ignored. */
export function releaseBrowserAttachmentFiles(paths: readonly string[]): void {
  for (const path of paths) {
    heldFiles.delete(path)
  }
}
