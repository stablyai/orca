import { createHash, randomBytes } from 'node:crypto'
import { lstat, realpath, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '../../../shared/agent-session/agent-session-attachments'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  openAuthorizedDocPreviewTarget,
  DOC_PREVIEW_PATH_AUTHORIZATION_ERROR
} from '../../../shared/document-preview/doc-preview-file-access'
import {
  agentSessionAttachmentStoreRoot,
  managedMessageAttachments
} from './agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from './agent-session-attachment-store-registry'

type FileProof = { uploadId: string; size: number; digest: string }
export type AttachmentEvidence = { version: 1; salt: string; files: FileProof[] }
type Reference = NonNullable<ReturnType<typeof managedMessageAttachments>>[number]
export type AttachmentScope = {
  stateDirectory: string
  sessionId: string
  messageId: string
  hostId: string
  workspaceId: string
  epoch: string
  contextEpoch: string
  threadId: string
  /** Used only in the salted hash input, never stored or sent. */
  accountContext: string
}

export function isAttachmentEvidence(value: unknown): value is AttachmentEvidence {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'salt' in value &&
    typeof value.salt === 'string' &&
    /^[a-f0-9]{32}$/.test(value.salt) &&
    'files' in value &&
    Array.isArray(value.files) &&
    value.files.length > 0 &&
    value.files.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'uploadId' in entry &&
        typeof entry.uploadId === 'string' &&
        'size' in entry &&
        typeof entry.size === 'number' &&
        Number.isSafeInteger(entry.size) &&
        entry.size >= 0 &&
        'digest' in entry &&
        typeof entry.digest === 'string' &&
        /^[a-f0-9]{64}$/.test(entry.digest)
    )
  )
}

class InvalidAttachment extends Error {}
const invalid = () => new InvalidAttachment('Cannot verify the original chat attachment.')

async function fileIdentity(handle: FileHandle, root: string, ref: Reference) {
  const [opened, path, parent, directory, canonical] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(ref.path, { bigint: true }),
    lstat(root),
    lstat(join(root, ref.uploadId)),
    realpath(ref.path)
  ])
  if (
    !parent.isDirectory() ||
    !directory.isDirectory() ||
    !opened.isFile() ||
    !path.isFile() ||
    opened.nlink !== 1n ||
    opened.dev !== path.dev ||
    opened.ino !== path.ino ||
    opened.size !== path.size ||
    opened.ctimeNs !== path.ctimeNs ||
    opened.mtimeNs !== path.mtimeNs ||
    canonical !== join(await realpath(root), ref.uploadId, ref.name)
  ) {
    throw invalid()
  }
  return {
    dev: String(opened.dev),
    ino: String(opened.ino),
    size: Number(opened.size),
    mtime: opened.mtimeNs,
    ctime: opened.ctimeNs
  }
}

async function hashFile(
  scope: AttachmentScope,
  root: string,
  ref: Reference,
  salt: string,
  remaining: number,
  signal: AbortSignal
): Promise<FileProof> {
  const store = getAgentSessionAttachmentStore()
  if (
    !store ||
    store.rootDir !== root ||
    !(await store.claimingSessions(ref.path)).includes(scope.sessionId)
  ) {
    throw invalid()
  }
  signal.throwIfAborted()
  await store.whenWritten(ref.path)
  signal.throwIfAborted()
  if (
    !(await lstat(root)).isDirectory() ||
    !(await lstat(join(root, ref.uploadId))).isDirectory() ||
    !(await lstat(ref.path)).isFile()
  ) {
    throw invalid()
  }
  const { handle } = await openAuthorizedDocPreviewTarget({
    boundaryPath: root,
    entryPath: ref.path,
    targetPath: ref.path,
    implicitRootPath: null,
    authorizedRootPaths: []
  })
  try {
    const identity = await fileIdentity(handle, root, ref)
    const { size, dev, ino } = identity
    if (size > Math.min(remaining, AGENT_SESSION_ATTACHMENT_MAX_BYTES)) {
      throw invalid()
    }
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          'orca.bot-attachment.v1',
          salt,
          scope.hostId,
          scope.workspaceId,
          scope.sessionId,
          scope.epoch,
          scope.contextEpoch,
          scope.threadId,
          scope.accountContext,
          scope.messageId,
          ref.uploadId,
          ref.name,
          dev,
          ino,
          size
        ])
      )
      .update('\0')
    const buffer = Buffer.alloc(Math.min(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES, size))
    for (let offset = 0; offset < size;) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset
      )
      if (!bytesRead) {
        throw invalid()
      }
      hash.update(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
    signal.throwIfAborted()
    if (!isDeepStrictEqual(identity, await fileIdentity(handle, root, ref))) {
      throw invalid()
    }
    return { uploadId: ref.uploadId, size, digest: hash.digest('hex') }
  } finally {
    await handle.close()
  }
}

async function readProof(
  scope: AttachmentScope,
  refs: Reference[],
  salt: string,
  signal: AbortSignal
): Promise<AttachmentEvidence> {
  const root = agentSessionAttachmentStoreRoot(scope.stateDirectory)
  const seen = new Map<string, FileProof>()
  let remaining = AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
  const files: FileProof[] = []
  for (const ref of refs) {
    signal.throwIfAborted()
    let proof = seen.get(ref.path)
    if (!proof) {
      if (seen.size >= AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
        throw invalid()
      }
      proof = await hashFile(scope, root, ref, salt, remaining, signal)
      seen.set(ref.path, proof)
      remaining -= proof.size
    }
    files.push(proof)
  }
  return { version: 1, salt, files }
}

// Undefined means no managed references. Null means an attachment was not verifiable.
export async function captureAttachmentEvidence(
  scope: AttachmentScope,
  body: AgentJournalMessageItem,
  salt?: string,
  cancel?: AbortSignal
): Promise<AttachmentEvidence | null | undefined> {
  const refs = managedMessageAttachments(
    agentSessionAttachmentStoreRoot(scope.stateDirectory),
    body
  )
  if (!refs) {
    return null
  }
  if (!refs.length) {
    return undefined
  }
  if (cancel?.aborted) {
    return null
  }
  const timeout = AbortSignal.timeout(10_000)
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout
  try {
    return await waitForPromiseWithSignal(
      readProof(scope, refs, salt ?? randomBytes(16).toString('hex'), signal),
      signal
    )
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error &&
        (error instanceof InvalidAttachment ||
          error.message === DOC_PREVIEW_PATH_AUTHORIZATION_ERROR ||
          ('code' in error && typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code))))
    ) {
      return null
    }
    throw error
  }
}

export async function matchesAttachmentEvidence(
  scope: AttachmentScope,
  body: AgentJournalMessageItem,
  proof: unknown,
  signal?: AbortSignal
): Promise<boolean> {
  if (!isAttachmentEvidence(proof)) {
    return false
  }
  return isDeepStrictEqual(proof, await captureAttachmentEvidence(scope, body, proof.salt, signal))
}
