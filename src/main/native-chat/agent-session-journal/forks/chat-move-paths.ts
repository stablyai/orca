import { botSentFilesOf } from '#shared/bots/connectors/bot-sent-files'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  referencedUploads,
  textReferences
} from '../../agent-session-attachments/agent-session-attachment-references'
import { collectNativeChatVisualFiles } from '#shared/native-chat/visuals/native-chat-visual-directive'

export type MoveReferences = {
  uploads: Map<string, Set<string>>
  visuals: Set<string>
  unclaimed?: Set<string>
}
type Body = JournalReplacementItem['body']

export function collectMoveReferences(root: string, body: Body, refs: MoveReferences) {
  if (body.kind === 'message' && body.role === 'assistant') {
    collectNativeChatVisualFiles(
      body.blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n\n'),
      refs.visuals
    )
  }
  if (
    body.kind !== 'message' &&
    body.kind !== 'tool-call' &&
    body.kind !== 'question' &&
    body.kind !== 'status'
  ) {
    return
  }
  for (const { uploadId, name } of referencedUploads(root, body)) {
    const names = refs.uploads.get(uploadId) ?? new Set<string>()
    names.add(name)
    refs.uploads.set(uploadId, names)
  }
}

export type MovePaths = { root: string; windows: boolean; names: Map<string, string[]> }

export function moveText(text: string, source: MovePaths, target: string, raw = false) {
  const sep = target.includes('\\') ? '\\' : '/'
  let from = 0
  let out = ''
  for (const { rootStart, idEnd, uploadId } of textReferences(
    source.root,
    text,
    source.windows ? 'win32' : 'linux'
  )) {
    if (rootStart < from || !/[\\/]/.test(text.charAt(idEnd))) {
      continue
    }
    const name = source.names.get(uploadId)?.find((n) => text.startsWith(n, idEnd + 1))
    if (!name) {
      continue
    }
    const end = idEnd + 1 + name.length
    const path = [target, uploadId, name].join(sep)
    const quote = text.charAt(rootStart - 1)
    const quoted = (quote === '"' || quote === "'") && text.charAt(end) === quote
    out +=
      text.slice(from, rootStart) + (!raw && !quoted && /[\s@]/.test(path) ? `"${path}"` : path)
    from = end
  }
  return from ? out + text.slice(from) : text
}

/** Only decoded bodies on the incoming side are mutated. */
export function moveBody(body: Body, source: MovePaths, target: string) {
  const path = (value: string) => moveText(value, source, target, true)
  if (body.kind === 'message') {
    for (const block of body.blocks) {
      if (block.type === 'text') {
        block.text = moveText(block.text, source, target)
      }
      if (block.type === 'image-ref' && block.path) {
        block.path = path(block.path)
      }
    }
  } else if (body.kind === 'tool-call') {
    if (body.outputImagePaths) {
      body.outputImagePaths = body.outputImagePaths.map(path)
    }
    if (body.readImagePaths) {
      body.readImagePaths = body.readImagePaths.map(path)
    }
    if (body.mcpApp) {
      body.mcpApp.snapshotPath = path(body.mcpApp.snapshotPath)
      body.mcpApp.documentPath = path(body.mcpApp.documentPath)
    }
  } else if (body.kind === 'question') {
    for (const answer of body.resolution.answers ?? []) {
      if (answer.attachments) {
        answer.attachments = answer.attachments.map(path)
      }
    }
  } else if (body.kind === 'status') {
    const sent = botSentFilesOf(body)
    if (sent && body.providerFrame) {
      for (const file of sent.files) {
        if (file.path) {
          file.path = path(file.path)
        }
      }
      body.providerFrame.payload.head = JSON.stringify(sent.files)
    }
  }
}
