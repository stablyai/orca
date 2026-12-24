import {
  appendFile,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  CONVERSATION_TRANSFER_MAX_BYTES,
  type ConversationTransferAgent,
  type ConversationTransferFile
} from '#shared/ai-vault/contracts/ai-vault-conversation-transfer'
import {
  ChunkedUploadRegistry,
  nextChunkedUploadLength
} from '../../native-chat/agent-session-attachments/chunked-upload-registry'
import { claudeProjectBuckets } from '../scanners/claude/claude-project-dir-encoding'
import { rewriteCopiedTranscript } from './conversation-transcript-rewrite'

type InFlightImport = {
  agent: ConversationTransferAgent
  fromId: string
  toId: string
  files: (ConversationTransferFile & { received: number })[]
  staging: string
  transcriptPath: string
  /** Claude's `<id>/` folder for subagents and tool output. */
  sessionDirectory: string | null
}

const UPLOAD_TTL_MS = 10 * 60_000

async function requireRealDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) {
    throw new Error('The conversation folder on this host is a link or a file.')
  }
}

/** Every path comes from the host's own store and workspace; a client names no destination. */
async function destination(
  agent: ConversationTransferAgent,
  target: { store: string; cwd: string },
  toId: string
): Promise<{ folder: string; transcriptPath: string; sessionDirectory: string | null }> {
  await mkdir(target.store, { recursive: true })
  if (agent === 'claude') {
    // Claude names the bucket after the real, NFC folder; a long path's hashed name comes last.
    const cwd = (await realpath(target.cwd)).normalize('NFC')
    const folder = join(target.store, [...claudeProjectBuckets(cwd)].at(-1)!)
    await mkdir(folder, { recursive: true })
    await requireRealDirectory(folder)
    return {
      folder,
      transcriptPath: join(folder, `${toId}.jsonl`),
      sessionDirectory: join(folder, toId)
    }
  }
  const stamp = new Date().toISOString().slice(0, 19)
  let folder = target.store
  for (const part of stamp.slice(0, 10).split('-')) {
    folder = join(folder, part)
    await mkdir(folder, { recursive: true })
    await requireRealDirectory(folder)
  }
  const name = `rollout-${stamp.replaceAll(':', '-')}-${toId}.jsonl`
  return { folder, transcriptPath: join(folder, name), sessionDirectory: null }
}

export class ConversationImports {
  private readonly uploads = new ChunkedUploadRegistry<InFlightImport>({
    maxConcurrent: 4,
    ttlMs: UPLOAD_TTL_MS,
    tooManyMessage: 'Too many conversations are being copied to this host.',
    notFoundMessage: 'This copy expired. Start it again.',
    onExpire: (upload) => void discard(upload)
  })

  constructor(private readonly createId: () => string = randomUUID) {}

  async begin(
    input: {
      agent: ConversationTransferAgent
      providerSessionId: string
      files: ConversationTransferFile[]
    },
    target: { store: string; cwd: string }
  ): Promise<{ uploadId: string }> {
    const { agent, files } = input
    const names = new Set(files.map((file) => file.name))
    if (
      files[0]?.name !== '' ||
      names.size !== files.length ||
      (agent === 'codex' && files.length > 1) ||
      files.reduce((total, file) => total + file.size, 0) > CONVERSATION_TRANSFER_MAX_BYTES
    ) {
      throw new Error('This conversation cannot be copied.')
    }
    const toId = this.createId()
    const { folder, transcriptPath, sessionDirectory } = await destination(agent, target, toId)
    const { uploadId, upload } = this.uploads.createWorking((id) => ({
      agent,
      fromId: input.providerSessionId,
      toId,
      files: files.map((file) => ({ ...file, received: 0 })),
      staging: join(folder, `.orca-import-${id}`),
      transcriptPath,
      sessionDirectory
    }))
    try {
      await mkdir(upload.staging, { mode: 0o700 })
    } catch (error) {
      this.uploads.delete(uploadId)
      throw error
    }
    this.uploads.settle(uploadId, 'idle')
    return { uploadId }
  }

  async append(
    uploadId: string,
    index: number,
    offset: number,
    bytesBase64: string
  ): Promise<void> {
    await this.withUpload(uploadId, 'idle', async (upload) => {
      const file = upload.files[index]
      if (!file) {
        throw new Error('This conversation cannot be copied.')
      }
      const chunk = Buffer.from(bytesBase64, 'base64')
      const next = nextChunkedUploadLength(
        { expectedLength: file.size, receivedLength: file.received },
        offset,
        chunk.length,
        { outOfOrder: 'The copy arrived out of order.', exceeded: 'The copy exceeded its size.' }
      )
      // Staged under the index, so a sent name never reaches the file system until publication.
      await appendFile(join(upload.staging, String(index)), chunk, { mode: 0o600 })
      file.received = next
    })
  }

  async commit(uploadId: string): Promise<{ sessionId: string }> {
    return this.withUpload(uploadId, 'done', async (upload) => {
      try {
        if (upload.files.some((file) => file.received !== file.size)) {
          throw new Error('The copy is incomplete.')
        }
        await publish(upload)
        return { sessionId: upload.toId }
      } finally {
        await discard(upload)
      }
    })
  }

  async cancel(uploadId: string): Promise<void> {
    const upload = this.uploads.peek(uploadId)
    if (upload && this.uploads.retire(uploadId)) {
      await discard(upload)
    }
  }

  private async withUpload<T>(
    uploadId: string,
    next: 'idle' | 'done',
    work: (upload: InFlightImport) => Promise<T>
  ): Promise<T> {
    const upload = this.uploads.require(uploadId)
    if (this.uploads.isWorking(uploadId)) {
      throw new Error('The copy arrived out of order.')
    }
    this.uploads.begin(uploadId)
    try {
      return await work(upload)
    } finally {
      // Cancelled while writing: the cancel left the staging folder to us.
      if (this.uploads.settle(uploadId, next)) {
        await discard(upload)
      }
    }
  }
}

function discard(upload: InFlightImport): Promise<void> {
  return rm(upload.staging, { recursive: true, force: true })
}

/** The transcript appears last and never replaces a file, so a half copy is never a conversation. */
async function publish(upload: InFlightImport): Promise<void> {
  const rewrite = async (index: number) =>
    rewriteCopiedTranscript(await readFile(join(upload.staging, String(index)), 'utf8'), upload)
  const stagedSession = join(upload.staging, 'session')
  for (const [index, file] of upload.files.entries()) {
    const staged = join(upload.staging, String(index))
    // An empty file sends no chunk.
    await appendFile(staged, '')
    if (index === 0) {
      continue
    }
    const [folder = '', name = ''] = file.name.split('/')
    await mkdir(join(stagedSession, folder), { recursive: true })
    const target = join(stagedSession, folder, name)
    await (folder === 'subagents'
      ? writeFile(target, await rewrite(index), { mode: 0o600 })
      : rename(staged, target))
  }
  const transcript = join(upload.staging, 'transcript')
  await writeFile(transcript, await rewrite(0), { mode: 0o600 })
  const sessionDirectory = upload.files.length > 1 ? upload.sessionDirectory : null
  if (sessionDirectory) {
    if (await lstat(sessionDirectory).catch(() => null)) {
      throw new Error('A conversation with this id already exists on this host.')
    }
    await rename(stagedSession, sessionDirectory)
  }
  try {
    // link, unlike rename, fails when the target exists.
    await link(transcript, upload.transcriptPath)
  } catch (error) {
    if (sessionDirectory) {
      await rm(sessionDirectory, { recursive: true, force: true })
    }
    throw error
  }
}
