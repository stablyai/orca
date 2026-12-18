import { basename, extname } from 'node:path'
import { MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES } from '../../shared/remote-runtime/rpc/local-runtime-rpc-limits'
import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListPage,
  ArtifactListItem,
  ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import {
  ARTIFACT_CLI_MAX_RPC_BYTES,
  artifactWriteRequestByteLength,
  validArtifactConfirmation
} from '../../shared/artifacts/artifacts'
import {
  parseRemoteArtifactInput,
  REMOTE_ARTIFACT_INPUT_ENV
} from '../../shared/artifacts/artifact-cli-bridge'
import { readArtifactFileWithinLimit } from '../../shared/artifacts/artifact-file-read'
import {
  ARTIFACT_SHARING_DISABLED_CODE,
  ARTIFACT_SHARING_DISABLED_MESSAGE,
  ARTIFACT_SHARING_DISABLED_NEXT_STEPS
} from '../../shared/artifacts/artifact-sharing-gate'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatArtifactListPage, formatArtifactShared } from './artifact-format'
import { printResult } from '../output/command-result-output'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { decodeInputText } from '../arguments/flag-or-stdin-payload'

function stringFlag(ctx: HandlerContext, name: string): string | undefined {
  const value = ctx.flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireStringFlag(ctx: HandlerContext, name: string): string {
  const value = stringFlag(ctx, name)
  if (!value) {
    throw new RuntimeClientError('invalid_argument', `Missing required ${name}.`)
  }
  return value
}

function cloudOptions(ctx: HandlerContext): ArtifactCloudOptions {
  const apiUrl = stringFlag(ctx, 'api-url') ?? process.env.ORCA_ARTIFACTS_API_URL?.trim()
  const authToken = process.env.ORCA_CLOUD_AUTH_TOKEN?.trim()
  return {
    ...(apiUrl ? { apiUrl } : {}),
    ...(authToken ? { authToken } : {})
  }
}

function rejectArtifactRemoteSelectionFlags(ctx: HandlerContext): void {
  rejectRemoteSelectionFlags(
    ctx.flags,
    'artifact commands; artifacts use the signed-in desktop account.'
  )
}

function artifactContentType(path: string): ArtifactWriteRequest['contentType'] | null {
  const extension = extname(path).toLowerCase()
  return ['.html', '.htm'].includes(extension)
    ? 'text/html'
    : ['.md', '.markdown'].includes(extension)
      ? 'text/markdown'
      : null
}

async function readStdinWithinLimit(maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    bytes += buffer.length
    if (bytes > maxBytes) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Artifact is too large for the Orca CLI transport. Use the browser upload page instead.'
      )
    }
    chunks.push(buffer)
  }
  return decodeInputText(Buffer.concat(chunks), 'stdin')
}

// Check before reading a large body; only explicit false denies, preserving older-host compatibility.
async function preflightPublishCapability(ctx: HandlerContext): Promise<void> {
  let enabled: unknown
  try {
    const response = await ctx.client.call<{
      settings?: { artifactSharingEnabled?: boolean }
    }>('settings.get')
    enabled = response.result?.settings?.artifactSharingEnabled
  } catch {
    return
  }
  if (enabled === false) {
    throw new RuntimeClientError(
      ARTIFACT_SHARING_DISABLED_CODE,
      ARTIFACT_SHARING_DISABLED_MESSAGE,
      { nextSteps: [...ARTIFACT_SHARING_DISABLED_NEXT_STEPS] }
    )
  }
}

async function readArtifactRequest(ctx: HandlerContext): Promise<ArtifactWriteRequest> {
  const remoteInput = parseRemoteArtifactInput(process.env[REMOTE_ARTIFACT_INPUT_ENV])
  const sourceKey =
    remoteInput?.sourceKey ?? resolveCallerFilePath(requireStringFlag(ctx, 'file'), ctx.cwd)
  const contentType = remoteInput?.contentType ?? artifactContentType(sourceKey)
  if (!contentType) {
    throw new RuntimeClientError('invalid_argument', 'Artifacts must be HTML or Markdown files.')
  }
  await preflightPublishCapability(ctx)
  const localRead = remoteInput
    ? null
    : await readArtifactFileWithinLimit(sourceKey, ARTIFACT_CLI_MAX_RPC_BYTES)
  if (localRead?.status === 'not-file') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Artifact file was not found or is not a file.'
    )
  }
  if (localRead?.status === 'too-large') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Artifact is too large for the Orca CLI transport. Use the browser upload page instead.'
    )
  }
  const content = remoteInput
    ? await readStdinWithinLimit(ARTIFACT_CLI_MAX_RPC_BYTES)
    : localRead?.status === 'ok'
      ? decodeInputText(localRead.bytes, sourceKey)
      : ''
  if (!content) {
    throw new RuntimeClientError('invalid_argument', 'Artifact file is empty.')
  }
  const request: ArtifactWriteRequest = {
    sourceKey,
    content,
    contentType,
    fileName: remoteInput?.fileName ?? basename(sourceKey),
    ...(ctx.flags.has('recover-pending')
      ? { recoverPendingCreate: requireStringFlag(ctx, 'recover-pending') }
      : {}),
    ...(ctx.flags.has('discard-pending')
      ? { discardPendingCreate: requireStringFlag(ctx, 'discard-pending') }
      : {}),
    ...cloudOptions(ctx)
  }
  if (!validArtifactConfirmation(request)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Supply one recovery choice with its confirmation code.'
    )
  }
  if (
    artifactWriteRequestByteLength(request) > ARTIFACT_CLI_MAX_RPC_BYTES ||
    Buffer.byteLength(JSON.stringify(request), 'utf8') > MAX_LOCAL_RUNTIME_RPC_MESSAGE_BYTES
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Artifact is too large for the Orca CLI transport. Use the browser upload page instead.'
    )
  }
  return request
}

function requireOperation<T>(operation: ArtifactCloudOperation<T>): T {
  if (operation.status === 'ok') {
    return operation.value
  }
  if (operation.status === 'reconnect-required') {
    throw new RuntimeClientError('authentication_required', 'Sign in to Orca and try again.')
  }
  throw new RuntimeClientError('authentication_unconfigured', operation.message)
}

export const ARTIFACT_HANDLERS: Record<string, CommandHandler> = {
  'artifacts list': async (ctx) => {
    rejectArtifactRemoteSelectionFlags(ctx)
    const cursor = stringFlag(ctx, 'cursor')
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListPage>>(
      'artifacts.list',
      {
        ...cloudOptions(ctx),
        ...(cursor ? { cursor } : {})
      }
    )
    const value = requireOperation(response.result)
    printResult({ ...response, result: value }, ctx.json, formatArtifactListPage)
  },
  'artifacts share': async (ctx) => {
    rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListItem>>(
      'artifacts.share',
      await readArtifactRequest(ctx)
    )
    const value = requireOperation(response.result)
    printResult({ ...response, result: value }, ctx.json, formatArtifactShared)
  },
  'artifacts update': async (ctx) => {
    rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListItem>>(
      'artifacts.update',
      await readArtifactRequest(ctx)
    )
    const value = requireOperation(response.result)
    printResult({ ...response, result: value }, ctx.json, formatArtifactShared)
  },
  'artifacts unshare': async (ctx) => {
    rejectArtifactRemoteSelectionFlags(ctx)
    const remoteInput = parseRemoteArtifactInput(process.env[REMOTE_ARTIFACT_INPUT_ENV])
    const sourceKey =
      remoteInput?.sourceKey ?? resolveCallerFilePath(requireStringFlag(ctx, 'file'), ctx.cwd)
    const response = await ctx.client.call<ArtifactCloudOperation<void>>('artifacts.unshare', {
      sourceKey,
      ...cloudOptions(ctx)
    })
    requireOperation(response.result)
    printResult({ ...response, result: { deleted: true } }, ctx.json, () => 'Artifact deleted.')
  },
  'artifacts delete': async (ctx) => {
    rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<void>>('artifacts.delete', {
      id: requireStringFlag(ctx, 'id'),
      ...cloudOptions(ctx)
    })
    requireOperation(response.result)
    printResult({ ...response, result: { deleted: true } }, ctx.json, () => 'Artifact deleted.')
  }
}
