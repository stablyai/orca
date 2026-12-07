import {
  attachmentTextChunkSchema,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import { translate } from '../../i18n/mobile-i18n'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import {
  artifactParams,
  captureFileMediaConnection,
  chunkRead,
  decodeChunkBase64,
  statRead,
  terminalArtifactChunkRead,
  terminalArtifactStatRead,
  type MobileMediaDownloadOptions,
  type MobileMediaDownloadTarget,
  type MobileFileMediaRpcSender
} from './mobile-file-media-download'

export type MobileVideoSource = {
  size: number
  read: (offset: number, length: number, signal: AbortSignal) => Promise<Uint8Array>
}

export async function openAttachmentVideoSource(
  read: AttachmentTextRead,
  path: string,
  signal: AbortSignal
): Promise<MobileVideoSource> {
  const { size, snapshot } = attachmentTextChunkSchema.parse(
    await read({ path, offset: 0, length: 1 }, signal)
  )
  return {
    size,
    async read(offset, length, rangeSignal) {
      const chunk = attachmentTextChunkSchema.parse(
        await read({ path, offset, length, expectedSnapshot: snapshot }, rangeSignal)
      )
      const bytes = decodeCanonicalBase64Bytes(chunk.contentBase64)
      if (
        !bytes ||
        chunk.snapshot !== snapshot ||
        chunk.size !== size ||
        chunk.bytesRead !== length ||
        bytes.length !== length ||
        chunk.eof !== (offset + length === size)
      ) {
        throw changedDuringPlayback()
      }
      return bytes
    }
  }
}

export async function openFileVideoSource(
  client: MobileFileMediaRpcSender,
  media: MobileMediaDownloadTarget,
  signal: AbortSignal,
  refreshArtifact?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
): Promise<MobileVideoSource> {
  let artifact = 'source' in media && media.source === 'terminalArtifact' ? media.artifact : null
  const params =
    'relativePath' in media
      ? { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath }
      : null
  const assertCurrent = captureFileMediaConnection(client)
  const options = { failWhenDisconnected: true, timeoutMs: 30_000, beforeSend: assertCurrent }
  const requestStat = async (rangeSignal: AbortSignal) => {
    const statOptions = { ...options, signal: rangeSignal }
    let reply = artifact
      ? await terminalArtifactStatRead.request(client, artifactParams(artifact), statOptions)
      : await statRead.request(client, params!, statOptions)
    if (!reply.ok && artifact && refreshArtifact) {
      assertCurrent()
      const refreshed = await refreshArtifact(artifact, reply.error, rangeSignal, options)
      rangeSignal.throwIfAborted()
      assertCurrent()
      if (refreshed) {
        artifact = refreshed
        reply = await terminalArtifactStatRead.request(
          client,
          artifactParams(artifact),
          statOptions
        )
      }
    }
    assertCurrent()
    return reply
  }
  const interpretStat = (reply: Awaited<ReturnType<typeof requestStat>>) =>
    artifact ? terminalArtifactStatRead.interpret(reply) : statRead.interpret(reply)
  const reply = await requestStat(signal)
  const stat = interpretStat(reply)
  const runtimeId = reply._meta?.runtimeId
  if (stat.isDirectory || stat.size === 0) {
    throw new Error(
      translate('files.fileMediaPreview.noPlayableMedia', 'This file has no playable media')
    )
  }
  let nextOffset = 0
  let checkedAt = Date.now()
  let statCheck: { signal: AbortSignal; promise: Promise<void> } | undefined
  return {
    size: stat.size,
    async read(offset, length, rangeSignal) {
      const needsStat = offset !== nextOffset || Date.now() - checkedAt >= 1000
      nextOffset = offset + length
      if (needsStat && statCheck?.signal !== rangeSignal) {
        const promise = requestStat(rangeSignal).then((latestReply) => {
          const latest = interpretStat(latestReply)
          if (
            latestReply._meta?.runtimeId !== runtimeId ||
            latest.isDirectory ||
            latest.size !== stat.size ||
            latest.mtime !== stat.mtime ||
            latest.ctime !== stat.ctime
          ) {
            throw changedDuringPlayback()
          }
          rangeSignal.throwIfAborted()
          checkedAt = Date.now()
        })
        statCheck = { signal: rangeSignal, promise }
      }
      if (statCheck?.signal === rangeSignal) {
        const pending = statCheck
        try {
          await pending.promise
        } finally {
          if (statCheck === pending) {
            statCheck = undefined
          }
        }
      }
      const readOptions = { ...options, signal: rangeSignal }
      const chunkReply = artifact
        ? await terminalArtifactChunkRead.request(
            client,
            { ...artifactParams(artifact), offset, length },
            readOptions
          )
        : await chunkRead.request(client, { ...params!, offset, length }, readOptions)
      assertCurrent()
      const chunk = artifact
        ? terminalArtifactChunkRead.interpret(chunkReply)
        : chunkRead.interpret(chunkReply)
      const bytes = decodeChunkBase64(chunk.contentBase64)
      if (
        chunkReply._meta?.runtimeId !== runtimeId ||
        bytes.length !== length ||
        chunk.bytesRead !== length ||
        chunk.eof !== (offset + length === stat.size)
      ) {
        throw changedDuringPlayback()
      }
      return bytes
    }
  }
}

function changedDuringPlayback(): Error {
  return new Error(
    translate(
      'files.fileMediaPreview.sourceChanged',
      'File changed during playback. Retry the preview.'
    )
  )
}
