// A shared link, received: the version it serves now, downloaded and read through the archive reader,
// and the files of the reviewed content written into a new home.
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { planBotFromPackage, type BotPackagePlan } from '../../../shared/bots/sharing/bot-package'
import { BOT_SHARE_MEMORY_INDEX } from '../../../shared/bots/sharing/bot-share-received'
import { BOT_SHARE_ERRORS } from '../../../shared/bots/sharing/bot-share-errors'
import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'
import { readBotPackageArchive, type ReadBotPackage } from './bot-package-archive'
import { buildBotPackageContent } from './bot-package-content'
import { archiveRawFiles } from './bot-package-content-files'
import { prepareRecipientContent, type BotRecipientContent } from './bot-share-recipient'
import type { BotShareClient, BotShareMoved, BotSharedVersion } from './bot-share-client'

export type BotShareFetchStep = 'resolve' | 'download' | 'unpack'

const SAFE_SERVER_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/
const SAFE_CODE_RE = /^(?:bot|skill)[-_][a-z0-9_-]{1,64}$/
const SAFE_ERRNO_RE = /^[A-Z][A-Z0-9_]{2,48}$/
const NET_ERROR_RE = /\b(net::ERR_[A-Z0-9_]+)\b/
const UNREACHABLE_ERRNO_RE =
  /^(?:ECONN|ENOTFOUND|ETIMEDOUT|EAI_|EHOST|ENET|EPIPE|ERR_TLS_|ERR_SSL_|ERR_CERT_|CERT_|UND_ERR_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/

function errnoOf(error: unknown): string | null {
  for (const candidate of [error, error instanceof Error ? error.cause : null]) {
    if (candidate && typeof candidate === 'object' && 'code' in candidate) {
      const { code } = candidate
      if (typeof code === 'string' && SAFE_ERRNO_RE.test(code)) {
        return code
      }
    }
  }
  return null
}

function statusCodeOf(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('statusCode' in error)) {
    return null
  }
  return typeof error.statusCode === 'number' && Number.isInteger(error.statusCode)
    ? error.statusCode
    : null
}

/** Step plus allowlisted HTTP status or code only; never URLs, tokens or package contents. */
export function reviewFailureLogDetail(step: BotShareFetchStep, error: unknown): string {
  if (error instanceof SkillCloudRequestError) {
    const code =
      error.code !== SKILL_CLOUD_UNCODED_ERROR && SAFE_SERVER_CODE_RE.test(error.code)
        ? ` code=${error.code}`
        : ''
    return `step=${step} status=${error.statusCode}${code}`
  }
  const message = error instanceof Error ? error.message : ''
  const status = statusCodeOf(error)
  const statusPart = status !== null ? ` status=${status}` : ''
  const code =
    NET_ERROR_RE.exec(message)?.[1] ??
    errnoOf(error) ??
    (SAFE_CODE_RE.test(message) ? message : null) ??
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
      ? error.name
      : 'unknown')
  return `step=${step}${statusPart} code=${code}`
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

type ReceiveFailure = 'unreachable' | 'newerSchema' | 'packageInvalid'

const RECEIVE_FAILURE_ENGLISH: Record<ReceiveFailure, string> = {
  unreachable: "Couldn't reach Orca Cloud. Check your connection and try again.",
  newerSchema: 'Update Orca to open this shared bot.',
  packageInvalid: "This shared bot couldn't be opened. Ask the person who shared it for a new link."
}

/** Clients find the code anywhere in the message; phones too old to know it show the message as is. */
export function receiveFailure(failure: ReceiveFailure): Error {
  return new Error(`${RECEIVE_FAILURE_ENGLISH[failure]} (${BOT_SHARE_ERRORS[failure]})`)
}

/** Classifies receive-only failures into share error codes; leaves existing codes and unknown errors alone. */
export function classifyBotShareReviewFailure(error: unknown): unknown {
  if (error instanceof SkillCloudRequestError) {
    return isTransientHttpStatus(error.statusCode) ? receiveFailure('unreachable') : error
  }
  if (!(error instanceof Error)) {
    return error
  }
  const { message } = error
  if (message === BOT_SHARE_ERRORS.newerSchema) {
    return receiveFailure('newerSchema')
  }
  if (message === BOT_SHARE_ERRORS.unavailable) {
    return error
  }
  if (message === 'skill-download-transport-failed') {
    const status = statusCodeOf(error)
    return status !== null && status >= 400 && status < 500 && !isTransientHttpStatus(status)
      ? receiveFailure('packageInvalid')
      : receiveFailure('unreachable')
  }
  const errno = errnoOf(error)
  if (
    message === 'skill-cloud-request-timeout' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    message === 'fetch failed' ||
    message === 'Failed to fetch' ||
    message === 'Proxy settings are invalid' ||
    NET_ERROR_RE.test(message) ||
    (errno !== null && UNREACHABLE_ERRNO_RE.test(errno))
  ) {
    return receiveFailure('unreachable')
  }
  if (
    message.startsWith('bot-package-') ||
    (message.startsWith('skill-package-') && message !== 'skill-package-extraction-write-failed') ||
    message.startsWith('skill-bundle-') ||
    (message.startsWith('skill-download-') &&
      message !== 'skill-download-write-failed' &&
      message !== 'skill-download-cancelled') ||
    message === 'skill-path-escape' ||
    message === 'skill-case-collision'
  ) {
    return receiveFailure('packageInvalid')
  }
  return error
}

export type BotShareDownloadPolicy = {
  temporaryRoot: string
  allowedOrigins: readonly string[]
  requireHttps: boolean
  fetcher?: typeof fetch
}

/** A version of a shared bot, unpacked into `directory`; `cleanup` removes it. */
export type FetchedSharedBot = {
  shareId: string
  version: BotSharedVersion
  read: ReadBotPackage
  directory: string
  cleanup: () => Promise<void>
}

const GrantSchema = lazyZodSchema(() => z.object({ url: z.string(), expiresAt: z.string() }))

/** The version the link serves now, or `versionId` exactly. Moved when the link no longer serves
 *  `versionId`; null when it was stopped or never existed. */
export async function fetchSharedBot(
  client: BotShareClient,
  policy: BotShareDownloadPolicy,
  shareId: string,
  versionId?: string,
  onStep?: (step: BotShareFetchStep) => void
): Promise<FetchedSharedBot | BotShareMoved | null> {
  onStep?.('resolve')
  let wanted = versionId
  if (!wanted) {
    const resolved = await client.resolveShare(shareId)
    if (!resolved || 'moved' in resolved) {
      return resolved
    }
    wanted = resolved.versionId
  }
  onStep?.('download')
  const granted = await client.downloadGrant(shareId, wanted)
  if (!granted || 'moved' in granted) {
    return granted
  }
  const { version } = granted
  const grant = GrantSchema.parse(granted.grant)
  const { downloadSkillPackageGrant } =
    await import('../../skills/package-download/skill-package-download')
  const downloaded = await downloadSkillPackageGrant({
    ...grant,
    expectedArchiveSha256: version.archiveSha256,
    expectedCompressedBytes: version.compressedBytes,
    temporaryRoot: policy.temporaryRoot,
    allowedOrigins: policy.allowedOrigins,
    requireHttps: policy.requireHttps,
    fetcher: policy.fetcher
  })
  onStep?.('unpack')
  const directory = await mkdtemp(join(policy.temporaryRoot, 'bot-share-'))
  try {
    const read = await readBotPackageArchive({
      archivePath: downloaded.archivePath,
      destinationDirectory: join(directory, 'content'),
      expected: {
        packageId: version.packageId,
        versionId: version.versionId,
        botDigest: version.packageDigest,
        archiveSha256: version.archiveSha256
      }
    })
    return {
      shareId,
      version,
      read,
      directory: join(directory, 'content'),
      cleanup: () => rm(directory, { recursive: true, force: true })
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  } finally {
    await downloaded.cleanup()
  }
}

/** Unpacks a fetched archive into recipient content and cleans up the temporary folder. */
export async function unpackFetchedSharedBot(
  shareId: string,
  fetched: FetchedSharedBot
): Promise<BotRecipientContent> {
  try {
    const { read, version } = fetched
    const content = buildBotPackageContent({
      bot: read.bot,
      files: await archiveRawFiles(fetched.directory, read.transport)
    })
    return prepareRecipientContent(
      content,
      {
        shareId,
        packageId: version.packageId,
        versionId: version.versionId,
        archiveSha256: read.archiveSha256,
        packageDigest: read.transport.botDigest,
        publisher: version.publisher.displayName,
        publishedAt: version.publishedAt
      },
      read.droppedKeys
    )
  } finally {
    await fetched.cleanup()
  }
}

/** A new home's received files exactly as reviewed, each where the plan puts it for the recipient's
 *  agent, over the starters its home was made with. */
export function recipientFiles(
  recipient: BotRecipientContent,
  plan: BotPackagePlan
): { to: string; text: string }[] {
  const memory = { from: BOT_SHARE_MEMORY_INDEX, to: BOT_SHARE_MEMORY_INDEX }
  return [...plan.files, memory].flatMap((file) => {
    const text = recipient.files.find((entry) => entry.path === file.from)?.text
    return text === undefined ? [] : [{ to: file.to, text }]
  })
}

/** The plan for a recipient's choices, over the reviewed files: the archive's are never read again. */
export function recipientPlan(
  recipient: BotRecipientContent,
  choice: Parameters<typeof planBotFromPackage>[2]
): BotPackagePlan {
  const inventory = recipient.files
    .filter((file) => file.path !== BOT_SHARE_MEMORY_INDEX)
    .map((file) => ({ path: file.path, executable: false }))
  return planBotFromPackage(recipient.bot, inventory, choice)
}
