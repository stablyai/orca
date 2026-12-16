// A shared link, received: the version it serves now, downloaded and read through the archive reader,
// and the files of the reviewed content written into a new home.
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { planBotFromPackage, type BotPackagePlan } from '../../../shared/bots/bot-package'
import { BOT_SHARE_MEMORY_INDEX } from '../../../shared/bots/bot-share-received'
import { BOT_SHARE_ERRORS, isBotShareTransportError } from '../../../shared/bots/bot-share-errors'
import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'
import { readBotPackageArchive, type ReadBotPackage } from './bot-package-archive'
import { buildBotPackageContent } from './bot-package-content'
import { archiveRawFiles } from './bot-package-content-files'
import { prepareRecipientContent, type BotRecipientContent } from './bot-share-recipient'
import type { BotShareClient, BotShareMoved, BotSharedVersion } from './bot-share-client'

const SIZE_REFUSALS = new Set([
  'skill_package_compressed_size_limit',
  'skill_package_expanded_size_limit',
  'skill_package_total_size_limit',
  'skill_package_storage_quota_exceeded'
])

/** The refusals the owner can act on, as share codes; anything else stays as the cloud sent it. */
export function botShareCloudRefusal(error: unknown): unknown {
  if (!(error instanceof SkillCloudRequestError)) {
    return isBotShareTransportError(error)
      ? new Error(BOT_SHARE_ERRORS.unreachable, { cause: error })
      : error
  }
  // Every bot route names its 404s, so an unnamed one is a cloud without bot routes registered.
  if (
    error.code === 'skill_package_bot_sharing_disabled' ||
    (error.statusCode === 404 && error.code === SKILL_CLOUD_UNCODED_ERROR)
  ) {
    return new Error(BOT_SHARE_ERRORS.unavailable, { cause: error })
  }
  if (error.code === 'skill_package_bot_avatar_invalid') {
    return new Error(BOT_SHARE_ERRORS.avatarRefused, { cause: error })
  }
  if (SIZE_REFUSALS.has(error.code)) {
    return new Error(BOT_SHARE_ERRORS.tooLarge, { cause: error })
  }
  if (error.statusCode === 429 || error.statusCode >= 500) {
    return new Error(BOT_SHARE_ERRORS.unreachable, { cause: error })
  }
  return error
}

const SAFE_SERVER_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/
const SAFE_KNOWN_CODE_RE =
  /^(?:bot_share_|bot-package-|bot-cloud-|skill-download-|skill-package-|skill-bundle-|skill-cloud-|skill-path-|skill-case-|skill_)[a-z0-9_-]{1,64}$/
const SAFE_ERRNO_RE =
  /^(?:E[A-Z0-9_]{2,31}|ERR_[A-Z0-9_]{2,48}|CERT_[A-Z0-9_]{2,48}|UND_ERR_[A-Z0-9_]{2,48}|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/
const NET_ERROR_RE = /\b(net::ERR_[A-Z0-9_]+)\b/

function safeErrno(value: unknown): string | null {
  if (!value || typeof value !== 'object' || !('code' in value) || typeof value.code !== 'string') {
    return null
  }
  return SAFE_ERRNO_RE.test(value.code) ? value.code : null
}

/** Step plus allowlisted error code or HTTP status only; never URLs, tokens or package contents. */
export function reviewFailureLogDetail(step: BotShareFetchStep, error: unknown): string {
  const raw = error instanceof Error && error.cause !== undefined ? error.cause : error
  const cloud =
    raw instanceof SkillCloudRequestError
      ? raw
      : error instanceof SkillCloudRequestError
        ? error
        : null
  if (cloud) {
    const code =
      cloud.code !== SKILL_CLOUD_UNCODED_ERROR && SAFE_SERVER_CODE_RE.test(cloud.code)
        ? ` code=${cloud.code}`
        : ''
    return `step=${step} status=${cloud.statusCode}${code}`
  }
  const rawMessage = raw instanceof Error ? raw.message : ''
  const netCode = NET_ERROR_RE.exec(rawMessage)?.[1]
  if (netCode) {
    return `step=${step} code=${netCode}`
  }
  const errno = safeErrno(raw) ?? (raw instanceof Error ? safeErrno(raw.cause) : null)
  if (errno) {
    return `step=${step} code=${errno}`
  }
  if (SAFE_KNOWN_CODE_RE.test(rawMessage)) {
    return `step=${step} code=${rawMessage}`
  }
  if (raw instanceof Error && (raw.name === 'AbortError' || raw.name === 'TimeoutError')) {
    return `step=${step} code=${raw.name}`
  }
  const outerMessage = error instanceof Error ? error.message : ''
  return `step=${step} code=${SAFE_KNOWN_CODE_RE.test(outerMessage) ? outerMessage : 'unknown'}`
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

export type BotShareFetchStep = 'resolve' | 'download' | 'unpack'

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
