import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { botSentFilesOf } from '#shared/bots/connectors/bot-sent-files'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../item-lifecycle/journal-payload-bounds'
import {
  agentSessionAttachmentReferences,
  textReferences,
  type AgentSessionAttachmentReferrer
} from '../../agent-session-attachments/agent-session-attachment-references'
import { attachmentContentUploadId } from '../../agent-session-attachments/agent-session-attachment-content-id'
import { isNativeChatAgentProse } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import { collectNativeChatVisualFiles } from '#shared/native-chat/visuals/native-chat-visual-directive'

export type MoveReferences = { uploads: Set<string>; visuals: Set<string> }
type Body = JournalReplacementItem['body']

type FileRow = Extract<Body, { kind: AgentSessionAttachmentReferrer['kind'] }>
/** Rows that can't name a file of the chat. A new kind of row doesn't compile until it is here or packed. */
const WITHOUT_FILES: Record<Exclude<Body['kind'], FileRow['kind']>, string> = {
  diff: 'names files of the project',
  approval: "names what the agent asked about, in the project or the person's folders",
  turn: 'holds times and ids',
  'agent-start': 'holds words and ids',
  'agent-handoff': 'holds words and ids',
  'automation-saved': "holds a bot's settings",
  'automation-run-not-started': "holds a bot's prompt",
  'wait-ended': "holds a bot's settings",
  'tool-added': 'names a program or address, not a file',
  'bot-item-note': "shows an item's comments, whose files go with the item"
}
const namesFiles = (body: Body): body is FileRow => !(body.kind in WITHOUT_FILES)

export function collectMoveReferences(root: string, body: Body, refs: MoveReferences) {
  if (body.kind === 'message' && isNativeChatAgentProse(body)) {
    collectNativeChatVisualFiles(
      body.blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n\n'),
      refs.visuals,
      // A move copies without limits, so nothing named has to stay behind.
      Infinity
    )
  }
  if (namesFiles(body)) {
    for (const uploadId of agentSessionAttachmentReferences(root, body)) {
      refs.uploads.add(uploadId)
    }
  }
}

/** The uploads of a bot that moves get ids of their own, the same for its items and for each of its chats. */
export const movedUploadIds = (moveId: string, uploadIds: Iterable<string>) =>
  new Map(
    Array.from(uploadIds, (id) => [
      id,
      attachmentContentUploadId(Buffer.from(`${moveId}:${id}`), true)
    ])
  )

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
  } else if (body.kind === 'status') {
    const sent = botSentFilesOf(body)
    if (sent && body.providerFrame) {
      const bound = (files: typeof sent.files) =>
        boundPayload(JSON.stringify(files), PROVIDER_FRAME_PAYLOAD_LIMITS)
      const moved = sent.files.map(({ name, path: file }) => ({
        name,
        ...(file ? { path: path(file) } : {})
      }))
      const payload = bound(moved)
      // Cut JSON shows nothing, so longer paths here cost the paths and not the names.
      body.providerFrame.payload = payload.truncated
        ? bound(moved.map(({ name }) => ({ name })))
        : payload
    }
  } else if (body.kind === 'bot-item-note') {
    for (const entry of body.entries) {
      if (entry.event === 'commented') {
        entry.text = moveText(entry.text, source, target)
        if (entry.question) {
          entry.question.text = moveText(entry.question.text, source, target)
        }
        entry.images?.forEach((image) => (image.path = path(image.path)))
      }
    }
  } else {
    body satisfies Exclude<Body, FileRow>
  }
}
