import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  sanitizeAgentSessionAttachmentName
} from '#shared/agent-session/agent-session-attachments'
import { AttachmentOverSizeLimitError } from '#shared/agent-session/agent-session-attachment-paged-read'
import {
  AttachmentTextSource,
  type AttachmentTextRead
} from '#shared/attachment-text/attachment-text-source'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { copyNameCandidate } from '#shared/file-import/import-copy-name'

function entryNames(paths: readonly string[]): string[] {
  const names = paths.map(sanitizeAgentSessionAttachmentName)
  const key = (name: string) => name.normalize().toUpperCase()
  // Reserve original names first, including a real "report copy.txt" later in the batch.
  const reserved = new Set(names.map(key))
  const copies = new Map<string, number>()
  return names.map((name) => {
    const original = key(name)
    let copy = copies.get(original)
    if (copy === undefined) {
      copies.set(original, 1)
      return name
    }
    let candidate: string
    do {
      candidate = copyNameCandidate(name, copy++)
    } while (reserved.has(key(candidate)))
    reserved.add(key(candidate))
    copies.set(original, copy)
    return candidate
  })
}

export async function* chatAttachmentZip(
  paths: readonly string[],
  read: AttachmentTextRead,
  signal: AbortSignal,
  onFile?: (file: { position: number; name: string } | null) => void
): AsyncGenerator<Uint8Array> {
  const { Zip, ZipPassThrough } = await import('fflate')
  // The browser download collects a Blob. Keep it within a single attachment's payload budget.
  let remaining = isWebClientLocation() ? AGENT_SESSION_ATTACHMENT_MAX_BYTES : Infinity
  const parts: Uint8Array[] = []
  const zip = new Zip((error, part) => {
    if (error) {
      throw error
    }
    if (part.length) {
      parts.push(part)
    }
  })
  const names = entryNames(paths)
  for (const [index, path] of paths.entries()) {
    signal.throwIfAborted()
    const name = names[index]!
    onFile?.({ position: index + 1, name })
    const entry = new ZipPassThrough(name)
    zip.add(entry)
    const source = new AttachmentTextSource(path, read)
    const abort = () => source.dispose()
    signal.addEventListener('abort', abort)
    try {
      for await (const bytes of source.bytes()) {
        if (source.size! > remaining) {
          throw new AttachmentOverSizeLimitError()
        }
        entry.push(bytes)
        // Drain this range before fetching the next one, including on a slow destination.
        yield* parts.splice(0)
      }
      remaining -= source.size!
      entry.push(new Uint8Array(), true)
      yield* parts.splice(0)
    } finally {
      signal.removeEventListener('abort', abort)
      source.dispose()
    }
  }
  onFile?.(null)
  zip.end()
  yield* parts
}
