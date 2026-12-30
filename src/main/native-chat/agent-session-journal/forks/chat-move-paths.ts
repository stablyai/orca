import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  agentSessionAttachmentReferences,
  textReferences
} from '../../agent-session-attachments/agent-session-attachment-references'
import { collectNativeChatVisualFiles } from '#shared/native-chat/visuals/native-chat-visual-directive'

export type MoveReferences = { uploads: Set<string>; visuals: Set<string> }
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
  if (body.kind === 'message' || body.kind === 'tool-call' || body.kind === 'question') {
    for (const uploadId of agentSessionAttachmentReferences(root, body)) {
      refs.uploads.add(uploadId)
    }
  }
}

export type MoveStore = { root: string; windows: boolean }
export type MovePaths = MoveStore & {
  names: Map<string, string[]>
  /** Uploads that got another id here. */
  ids?: Map<string, string>
}

const CLOSING: Record<string, string> = { '"': '"', "'": "'", '`': '`', '<': '>' }

export function moveText(text: string, source: MovePaths, target: MoveStore, raw = false) {
  // A folder name may hold a backslash on Mac and Linux, so the path can't tell.
  const sep = target.windows ? '\\' : '/'
  let from = 0
  let out = ''
  for (const { rootStart, idEnd, uploadId } of textReferences(
    source.root,
    text,
    source.windows ? 'win32' : 'linux'
  )) {
    const names = source.names.get(uploadId)
    if (rootStart < from || !names) {
      continue
    }
    const after = text.charAt(idEnd)
    const named = after === '/' || (source.windows && after === '\\')
    const isHere = (n: string) => {
      const here = text.slice(idEnd + 1, idEnd + 1 + n.length)
      return here === n || (source.windows && here.toLowerCase() === n.toLowerCase())
    }
    const name = named && names.find(isHere)
    const end = name ? idEnd + 1 + name.length : idEnd
    const path = [target.root, source.ids?.get(uploadId) ?? uploadId, ...(name ? [name] : [])].join(
      sep
    )
    const before = text.charAt(rootStart - 1)
    const plain = raw || !name || CLOSING[before] === text.charAt(end) || !/[\s@]/.test(path)
    const link = text.startsWith('](', rootStart - 2)
    out += text.slice(from, rootStart) + (plain ? path : link ? `<${path}>` : `"${path}"`)
    from = end
  }
  return from ? out + text.slice(from) : text
}

/** Only decoded bodies on the incoming side are mutated. */
export function moveBody(body: Body, source: MovePaths, target: MoveStore) {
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
  }
}
