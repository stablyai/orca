import { basename } from 'node:path'
import { z } from 'zod'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '#shared/agent-session/agent-session-attachments'
import {
  AGENT_SEND_IMAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { errorMessage } from '#shared/errors/error-message'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { agentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const ImageSendHostStatus = z.object({
  runtimeId: z.string().optional(),
  capabilities: z.array(z.string()).optional()
})

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', `${message} Nothing was sent.`)
}

function uploadError(error: unknown): unknown {
  return error instanceof RuntimeClientError && !error.message.includes('Nothing was sent.')
    ? new RuntimeClientError(error.code, `${error.message} Nothing was sent.`, error.data)
    : error
}

async function prepareImages(rawPaths: readonly string[], cwd: string) {
  if (rawPaths.length > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
    invalid(`At most ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT} images per message.`)
  }
  const files: { name: string; buffer: Buffer }[] = []
  let total = 0
  for (const rawPath of rawPaths) {
    const resolved = resolveCallerFilePath(rawPath, cwd)
    const { buffer } = await readNodeFileWithinLimit(resolved, AGENT_SESSION_ATTACHMENT_MAX_BYTES, {
      regularFileOnly: true
    }).catch((err: unknown) => invalid(`Could not read "${rawPath}": ${errorMessage(err)}.`))
    const sig = detectImageFileSignature(buffer)
    if (!sig) {
      invalid(`"${rawPath}" is not a supported image (PNG, JPEG, GIF, or WebP).`)
    }
    if ((total += buffer.byteLength) > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES) {
      invalid(
        `Images exceed ${AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES / (1024 * 1024)} MB total.`
      )
    }
    const rawName = basename(resolved) || 'image'
    // Preview reads and ACP dispatch derive MIME type from the stored extension.
    files.push({
      name:
        agentInlineImageMimeType(rawName) === sig.mimeType
          ? rawName
          : `${rawName}.${sig.extension}`,
      buffer
    })
  }
  return files
}

function assertImageSendStatus(raw: unknown, hostLabel: string, expectedRuntimeId?: string): void {
  const status = ImageSendHostStatus.safeParse(raw)
  const caps = status.success ? (status.data.capabilities ?? []) : []
  if (
    !caps.includes(AGENT_SEND_IMAGES_RUNTIME_CAPABILITY) ||
    !caps.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host doesn't support sending images with \`orca agent send\` yet. Update Orca on ${hostLabel}. Nothing was sent.`,
      { requestSent: false, effectsApplied: false }
    )
  }
  if (
    expectedRuntimeId &&
    (!status.success || !status.data.runtimeId || status.data.runtimeId !== expectedRuntimeId)
  ) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'The Orca host restarted before the message was sent. Run the command again. Nothing was sent.',
      { requestSent: false, effectsApplied: false }
    )
  }
}

/** Verifies image support and runtime identity on the connection that dispatches `agent.send`. */
export function imageSendRequestSelection(
  params: Record<string, unknown>,
  hostLabel: string,
  preflightRuntimeId?: string
) {
  return {
    paramsForStatus: (raw: unknown) => {
      assertImageSendStatus(raw, hostLabel, preflightRuntimeId)
      return params
    }
  }
}

/** Validates local image files, checks host support, and uploads bytes into the chat's store. */
export async function uploadAgentSendImages(
  client: RuntimeClient,
  agentId: string,
  rawPaths: readonly string[],
  cwd: string,
  hostLabel: string
): Promise<{ paths: string[]; preflightRuntimeId?: string }> {
  const files = await prepareImages(rawPaths, cwd)
  const status = await client.call('status.get', undefined)
  assertImageSendStatus(status.result, hostLabel)
  const preflightRuntimeId = status._meta?.runtimeId ?? status.result.runtimeId ?? undefined
  const opts = preflightRuntimeId ? { preflightRuntimeId } : undefined
  const paths: string[] = []
  for (const { name, buffer } of files) {
    const { uploadId } = (
      await client
        .call(
          'agentSessionAttachment.uploadStart',
          { agent: agentId, name, byteLength: buffer.byteLength },
          opts
        )
        .catch((error: unknown) => {
          throw uploadError(error)
        })
    ).result
    try {
      for (
        let offset = 0;
        offset < buffer.byteLength;
        offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
      ) {
        const contentBase64 = buffer
          .subarray(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
          .toString('base64')
        await client.call(
          'agentSessionAttachment.uploadAppend',
          { uploadId, offset, contentBase64 },
          opts
        )
      }
      paths.push(
        (await client.call('agentSessionAttachment.uploadCommit', { uploadId }, opts)).result.path
      )
    } catch (error) {
      await client.call('agentSessionAttachment.uploadAbort', { uploadId }, opts).catch(() => {})
      throw uploadError(error)
    }
  }
  return { paths, preflightRuntimeId }
}
