// `attachment.open`: a chat attachment store file, on this computer or a paired server, opened from a
// private copy. The store's own read checks the path, so this never reads anything else.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join, posix, win32 } from 'node:path'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_ATTACHMENTS_DIR_NAME,
  sanitizeAgentSessionAttachmentName
} from '../../../../shared/agent-session/agent-session-attachments'
import { readAttachmentBase64InRanges } from '../../../../shared/agent-session/agent-session-attachment-paged-read'
import type { AttachmentTextRequest } from '../../../../shared/attachment-text/attachment-text-source'
import {
  parseExecutionHostId,
  type ParsedExecutionHost
} from '../../../../shared/execution-host/execution-host'
import { PLUGIN_ATTACHMENT_OPEN_EXTENSIONS } from '../../../../shared/plugins/workers/plugin-host-api-attachment'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import type { PluginActionConfirmation } from '../../consent/plugin-confirmation-subject'
import {
  isAgentSessionAttachmentPartFile,
  isAgentSessionAttachmentUploadId
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'

export type AttachmentRangeRead = (request: AttachmentTextRequest) => Promise<unknown>

export type PluginAttachmentOpenDeps = {
  /** The calling plugin: each keeps copies of its own. */
  pluginId: string
  /** Where the copies go; Orca empties it when it starts. */
  copiesDir: string
  /** The store read of the host that holds the file; it refuses paths outside its store. */
  readerFor: (
    host: Extract<ParsedExecutionHost, { kind: 'local' | 'runtime' }>
  ) => Promise<{ read: AttachmentRangeRead; hostName: string | null }>
  /** Asks the person, unless they always allowed this plugin; `hostName` null is this computer. */
  confirm: (file: {
    fileName: string
    hostName: string | null
  }) => Promise<PluginActionConfirmation>
  /** Throws once the plugin lost its approval. */
  assertActive: () => void
  /** '' once opened, else why not. */
  open: (path: string) => Promise<string>
  /** False when the copy could not be marked; it is then not opened. */
  markDownloaded: (path: string) => Promise<boolean>
}

/** The upload id and file name of a path shaped like `<store>/<upload id>/<name>` on any OS. */
function storeFileOf(path: string): { uploadId: string; name: string } | null {
  if (!posix.isAbsolute(path) && !win32.isAbsolute(path)) {
    return null
  }
  const parts = path.split(/[\\/]/)
  const [store, uploadId, name] = parts.slice(-3)
  if (
    parts.includes('..') ||
    store !== AGENT_SESSION_ATTACHMENTS_DIR_NAME ||
    !uploadId ||
    !isAgentSessionAttachmentUploadId(uploadId) ||
    !name ||
    isAgentSessionAttachmentPartFile(name) ||
    sanitizeAgentSessionAttachmentName(name) !== name
  ) {
    return null
  }
  return { uploadId, name }
}

export async function openPluginAttachment(
  params: { hostId: string; path: string },
  deps: PluginAttachmentOpenDeps
): Promise<PluginHostResult<'attachment.open'>> {
  const host = parseExecutionHostId(params.hostId)
  if (host?.kind !== 'local' && host?.kind !== 'runtime') {
    throw new Error('hostId must be local or runtime:<environment>')
  }
  const file = storeFileOf(params.path)
  if (!file) {
    throw new Error('path is not a file in a chat attachment store')
  }
  const extension = extname(file.name).slice(1).toLowerCase()
  if (!PLUGIN_ATTACHMENT_OPEN_EXTENSIONS.includes(extension)) {
    throw new Error(`plugins cannot open ${extension ? `.${extension}` : 'these'} files`)
  }
  const { read, hostName } = await deps.readerFor(host)
  const answer = await deps.confirm({ fileName: file.name, hostName })
  if (answer !== 'allowed') {
    return { opened: false, reason: answer === 'cancelled' ? 'cancelled' : 'consent-unavailable' }
  }
  // Each range first: a plugin that lost its approval mid-read fetches nothing more.
  const content = await readAttachmentBase64InRanges(
    (request) => {
      deps.assertActive()
      return read(request)
    },
    params.path,
    AGENT_SESSION_ATTACHMENT_MAX_BYTES,
    { concurrency: 2 }
  )
  if (content === null) {
    throw new Error('the file is larger than 50 MB')
  }
  const bytes = Buffer.from(content, 'base64')
  // The read may have taken a while: nothing is kept for a plugin that lost its approval.
  deps.assertActive()
  // Why per plugin, host and upload: two files of one name, one id on two hosts, or one file
  // opened by two plugins never share a copy, so one plugin's refusal never removes another's.
  const owner = createHash('sha256').update(`${deps.pluginId}\0${host.id}`).digest('hex')
  const dir = join(deps.copiesDir, owner.slice(0, 16), file.uploadId)
  const target = join(dir, file.name)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  // An app may still hold the earlier copy open; the same bytes need no new write.
  const earlier = await readFile(target).catch(() => null)
  const wrote = !earlier?.equals(bytes)
  if (wrote) {
    await publish(target, bytes, deps.markDownloaded)
  }
  try {
    deps.assertActive()
  } catch (error) {
    if (wrote) {
      await rm(target, { force: true })
    }
    throw error
  }
  const failure = await deps.open(target)
  return failure ? { opened: false, reason: 'not-confirmed' } : { opened: true }
}

/** Written and marked under a private name, then renamed: an opener never sees a partial or
 *  unmarked copy, and one that holds the earlier copy keeps it. */
async function publish(
  target: string,
  bytes: Buffer,
  markDownloaded: (path: string) => Promise<boolean>
): Promise<void> {
  const staged = join(dirname(target), `.${randomUUID()}.part`)
  try {
    await writeFile(staged, bytes, { mode: 0o600, flag: 'wx' })
    if (!(await markDownloaded(staged))) {
      throw new Error('the copy could not be marked as downloaded, so it was not opened')
    }
    await rename(staged, target)
  } finally {
    await rm(staged, { force: true })
  }
}
