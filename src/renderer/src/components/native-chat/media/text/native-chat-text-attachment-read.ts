import { useAppStore } from '@/store/index'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import {
  isBrowserAttachmentFileToken,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import { sharedPromiseSettlementWaiters } from '../../../../../../shared/concurrency/promise-settlement-waiters'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  readRuntimeFileChunk,
  statRuntimeReadTarget
} from '@/runtime/files/reads/runtime-file-range-client'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AttachmentTextRead } from '../../../../../../shared/attachment-text/attachment-text-source'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import { AttachmentOverSizeLimitError } from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isNativeChatStagedFileInScope } from '../../drafts/native-chat-draft-attachment-staging'

export type StagedChatAttachmentSource = {
  scope: string
  path: string
}

export function isPairedStagedAttachmentTarget(
  target: RuntimeClientTarget | null | undefined,
  path: string
): boolean {
  return (
    target?.kind === 'environment' ||
    isBrowserAttachmentFileToken(path) ||
    getPairedWebClientEnvironmentId(useAppStore.getState()) !== null
  )
}

const STAGED_EXPIRED_ERROR = 'This attachment is no longer pending on this device.'
const STAGED_CHANGED_ERROR = 'Attachment changed while it was loading.'
const STAGED_READ_ERROR =
  'Unable to read this attachment on this device. The file may have been removed or changed.'

function metadataSnapshot(size: number, mtime: number, ctime = 0): string {
  const hex = (value: number) =>
    Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0))
      .toString(16)
      .padStart(16, '0')
      .slice(-16)
  return `${hex(size)}${hex(Math.round(mtime * 1000))}${hex(Math.round(ctime * 1000))}${'0'.repeat(16)}`
}

async function readBlobChunk(
  blob: Blob,
  snapshot: string,
  offset: number,
  length: number,
  expectedSnapshot?: string,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  if (blob.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    throw new AttachmentOverSizeLimitError('This file is too large to preview.')
  }
  if (expectedSnapshot && expectedSnapshot !== snapshot) {
    throw new Error(STAGED_CHANGED_ERROR)
  }
  const bytes = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
  signal?.throwIfAborted()
  return {
    snapshot,
    size: blob.size,
    bytesRead: bytes.length,
    contentBase64: encodeBase64Bytes(bytes),
    eof: offset + bytes.length >= blob.size
  }
}

function createStagedChatAttachmentReader(
  stagedSource: StagedChatAttachmentSource
): AttachmentTextRead {
  const assertCurrent = () => {
    if (!isNativeChatStagedFileInScope(stagedSource.scope, stagedSource.path)) {
      throw new Error(STAGED_EXPIRED_ERROR)
    }
  }
  const wait = <T>(promise: Promise<T>, signal?: AbortSignal) =>
    sharedPromiseSettlementWaiters(promise).wait({ signal, timeoutMs: 15_000 })
  const localArgs: RuntimeFileReadArgs = {
    target: { kind: 'local' },
    filePath: stagedSource.path,
    access: userNamedFileAccess()
  }
  return Object.assign(
    async (request: Parameters<AttachmentTextRead>[0], signal?: AbortSignal) => {
      signal?.throwIfAborted()
      assertCurrent()
      if (request.path !== stagedSource.path) {
        throw new Error(STAGED_EXPIRED_ERROR)
      }
      if (isBrowserAttachmentFileToken(stagedSource.path)) {
        const file = readBrowserAttachmentFile(stagedSource.path)
        if (!file) {
          throw new Error(STAGED_EXPIRED_ERROR)
        }
        const chunk = await readBlobChunk(
          file,
          metadataSnapshot(file.size, file.lastModified),
          request.offset,
          request.length,
          request.expectedSnapshot,
          signal
        )
        assertCurrent()
        return chunk
      }
      try {
        const stat = await wait(statRuntimeReadTarget(localArgs), signal)
        signal?.throwIfAborted()
        assertCurrent()
        if (stat.isDirectory) {
          throw new Error(STAGED_READ_ERROR)
        }
        if (stat.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
          throw new AttachmentOverSizeLimitError('This file is too large to preview.')
        }
        const snapshot = metadataSnapshot(stat.size, stat.mtime, stat.ctime)
        if (request.expectedSnapshot && request.expectedSnapshot !== snapshot) {
          throw new Error(STAGED_CHANGED_ERROR)
        }
        if (stat.size === 0 || request.offset >= stat.size) {
          return { snapshot, size: stat.size, bytesRead: 0, contentBase64: '', eof: true }
        }
        const chunk = await wait(
          readRuntimeFileChunk(localArgs, null, request.offset, request.length),
          signal
        )
        signal?.throwIfAborted()
        assertCurrent()
        const expectedBytes = Math.min(request.length, stat.size - request.offset)
        if (chunk.bytesRead !== expectedBytes) {
          throw new Error(STAGED_CHANGED_ERROR)
        }
        const afterStat = await wait(statRuntimeReadTarget(localArgs), signal)
        signal?.throwIfAborted()
        assertCurrent()
        if (
          afterStat.isDirectory ||
          metadataSnapshot(afterStat.size, afterStat.mtime, afterStat.ctime) !== snapshot
        ) {
          throw new Error(STAGED_CHANGED_ERROR)
        }
        return {
          snapshot,
          size: stat.size,
          bytesRead: chunk.bytesRead,
          contentBase64: chunk.contentBase64,
          eof: request.offset + chunk.bytesRead >= stat.size
        }
      } catch (error) {
        signal?.throwIfAborted()
        if (
          error instanceof AttachmentOverSizeLimitError ||
          (error instanceof Error &&
            (error.message === STAGED_EXPIRED_ERROR || error.message === STAGED_CHANGED_ERROR))
        ) {
          throw error
        }
        throw new Error(STAGED_READ_ERROR)
      }
    },
    { assertCurrent }
  )
}

export function createChatAttachmentReader(
  target: RuntimeClientTarget | null,
  text?: string,
  stagedSource?: StagedChatAttachmentSource
): AttachmentTextRead {
  if (text !== undefined) {
    const blob = new Blob([text])
    return ({ offset, length, expectedSnapshot }, signal) =>
      readBlobChunk(blob, '0'.repeat(64), offset, length, expectedSnapshot, signal)
  }
  if (stagedSource) {
    return createStagedChatAttachmentReader(stagedSource)
  }
  if (!target) {
    return async () => {
      throw new Error('The attachment host is unavailable. Reconnect and retry.')
    }
  }
  const environmentId =
    target.kind === 'local' ? getPairedWebClientEnvironmentId(useAppStore.getState()) : null
  if (environmentId) {
    target = { kind: 'environment', environmentId }
  }
  const owner = target
  const wait = <T>(promise: Promise<T>, signal?: AbortSignal) =>
    sharedPromiseSettlementWaiters(promise).wait({ signal, timeoutMs: 15_000 })
  const expectedEnvironmentPairingRevision =
    owner.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(owner.environmentId)
      : undefined
  let status: Promise<RuntimeStatus> | undefined
  const assertCurrent = () => {
    if (
      owner.kind === 'environment' &&
      getRuntimeEnvironmentRevision(owner.environmentId) !== expectedEnvironmentPairingRevision
    ) {
      throw new Error('Connection changed. Close this attachment and reopen it.')
    }
  }
  return Object.assign(
    async (request: Parameters<AttachmentTextRead>[0], signal?: AbortSignal) => {
      signal?.throwIfAborted()
      assertCurrent()
      if (!request.expectedSnapshot) {
        status = undefined
      }
      status ??= callRuntimeRpc<RuntimeStatus>(owner, 'status.get', undefined, {
        expectedEnvironmentPairingRevision,
        signal,
        timeoutMs: 15_000
      })
      const host = await wait(status, signal)
      signal?.throwIfAborted()
      assertCurrent()
      if (!host.capabilities?.includes(AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY)) {
        throw new Error(
          'This host cannot open text attachments yet. Update Orca on that host, then retry.'
        )
      }
      try {
        return await wait(
          callRuntimeRpc(owner, 'agentSessionAttachment.readTextChunk', request, {
            expectedEnvironmentPairingRevision,
            expectedEnvironmentRuntimeId: host.runtimeId,
            timeoutMs: 15_000,
            signal
          }),
          signal
        )
      } catch {
        signal?.throwIfAborted()
        throw new Error(
          'Unable to read this attachment on its host. Reconnect and try again. The file may have been removed or changed.'
        )
      }
    },
    { assertCurrent }
  )
}
