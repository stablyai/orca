import { basename, extname } from 'node:path'
import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListPage,
  ArtifactListItem,
  ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { ARTIFACT_CLI_MAX_RPC_BYTES } from '../../shared/artifacts/artifacts'
import {
  parseRemoteArtifactInput,
  REMOTE_ARTIFACT_INPUT_ENV
} from '../../shared/artifacts/artifact-cli-bridge'
import { readArtifactFileWithinLimit } from '../../shared/artifacts/artifact-file-read'
import {
  ARTIFACT_SHARING_DISABLED_CODE,
  ARTIFACT_SHARING_TEAM_BLOCKED_MESSAGE,
  artifactSharingDisabledError
} from '../../shared/artifacts/artifact-sharing-gate'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  REMOTE_SELECTION_FLAGS,
  rejectRemoteSelectionFlags
} from '../dispatch/remote-selection-flag-rejection'
import {
  publishingHostSignInError,
  readPublishingServerName,
  withOldHostRecovery
} from '../hosts/publishing-host-name'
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

async function rejectArtifactRemoteSelectionFlags(ctx: HandlerContext): Promise<void> {
  if (!REMOTE_SELECTION_FLAGS.some((flag) => ctx.flags.has(flag))) {
    return
  }
  const server = await readPublishingServerName(ctx)
  rejectRemoteSelectionFlags(
    ctx.flags,
    server === null
      ? 'artifact commands; artifacts use the signed-in desktop account.'
      : `artifact commands. Publishes as the Orca account signed in on ${server ?? 'this host'}.`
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
  let settings: { artifactSharingEnabled?: boolean; artifactSharingBlockedByTeam?: boolean }
  try {
    const response = await ctx.client.call<{ settings?: typeof settings }>('settings.get')
    settings = response.result?.settings ?? {}
  } catch {
    return
  }
  // A team block locks the switch, so pointing at it would not help.
  if (settings.artifactSharingBlockedByTeam === true) {
    throw new RuntimeClientError(
      ARTIFACT_SHARING_DISABLED_CODE,
      ARTIFACT_SHARING_TEAM_BLOCKED_MESSAGE
    )
  }
  if (settings.artifactSharingEnabled !== false) {
    return
  }
  const server = await readPublishingServerName(ctx)
  // Without status the runtime's own gate refuses with its host's wording.
  if (server === undefined) {
    return
  }
  const { message, nextSteps } = artifactSharingDisabledError(server)
  throw new RuntimeClientError(ARTIFACT_SHARING_DISABLED_CODE, message, { nextSteps })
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
    ...cloudOptions(ctx)
  }
  if (Buffer.byteLength(JSON.stringify(request), 'utf8') > ARTIFACT_CLI_MAX_RPC_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Artifact is too large for the Orca CLI transport. Use the browser upload page instead.'
    )
  }
  return request
}

async function requireOperation<T>(
  ctx: HandlerContext,
  operation: ArtifactCloudOperation<T>
): Promise<T> {
  if (operation.status === 'ok') {
    return operation.value
  }
  if (operation.status === 'reconnect-required') {
    throw await publishingHostSignInError(ctx)
  }
  throw new RuntimeClientError('authentication_unconfigured', operation.message)
}

const ARTIFACT_COMMANDS: Record<string, CommandHandler> = {
  'artifacts list': async (ctx) => {
    await rejectArtifactRemoteSelectionFlags(ctx)
    const cursor = stringFlag(ctx, 'cursor')
    const apiUrl = stringFlag(ctx, 'api-url')
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListPage>>(
      'artifacts.list',
      {
        ...cloudOptions(ctx),
        ...(cursor ? { cursor } : {})
      }
    )
    const value = await requireOperation(ctx, response.result)
    printResult({ ...response, result: value }, ctx.json, (page) =>
      formatArtifactListPage(page, apiUrl)
    )
  },
  'artifacts share': async (ctx) => {
    await rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListItem>>(
      'artifacts.share',
      await readArtifactRequest(ctx)
    )
    const value = await requireOperation(ctx, response.result)
    printResult({ ...response, result: value }, ctx.json, formatArtifactShared)
  },
  'artifacts update': async (ctx) => {
    await rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<ArtifactListItem>>(
      'artifacts.update',
      await readArtifactRequest(ctx)
    )
    const value = await requireOperation(ctx, response.result)
    printResult({ ...response, result: value }, ctx.json, formatArtifactShared)
  },
  'artifacts unshare': async (ctx) => {
    await rejectArtifactRemoteSelectionFlags(ctx)
    const remoteInput = parseRemoteArtifactInput(process.env[REMOTE_ARTIFACT_INPUT_ENV])
    const sourceKey =
      remoteInput?.sourceKey ?? resolveCallerFilePath(requireStringFlag(ctx, 'file'), ctx.cwd)
    const response = await ctx.client.call<ArtifactCloudOperation<void>>('artifacts.unshare', {
      sourceKey,
      ...cloudOptions(ctx)
    })
    await requireOperation(ctx, response.result)
    printResult({ ...response, result: { deleted: true } }, ctx.json, () => 'Artifact deleted.')
  },
  'artifacts delete': async (ctx) => {
    await rejectArtifactRemoteSelectionFlags(ctx)
    const response = await ctx.client.call<ArtifactCloudOperation<void>>('artifacts.delete', {
      id: requireStringFlag(ctx, 'id'),
      ...cloudOptions(ctx)
    })
    await requireOperation(ctx, response.result)
    printResult({ ...response, result: { deleted: true } }, ctx.json, () => 'Artifact deleted.')
  }
}

export const ARTIFACT_HANDLERS: Record<string, CommandHandler> = Object.fromEntries(
  Object.entries(ARTIFACT_COMMANDS).map(([key, handler]) => [
    key,
    withOldHostRecovery('artifacts', handler)
  ])
)
