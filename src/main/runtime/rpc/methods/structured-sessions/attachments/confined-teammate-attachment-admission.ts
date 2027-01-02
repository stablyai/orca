import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botShareReachesSession } from '../../../../../bots/team-share/bot-share-chats'
import { parseAgentSessionAttachmentStorePath } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { BotShareCallerScope } from '../../../callers/rpc-caller-scope'
import { InvalidArgumentError, type RpcContext } from '../../../core'

export const CONFINED_TEAMMATE_ATTACHMENT_ERROR = 'Attachment path is not allowed for this caller.'

const ALLOWED_IMAGE_URL_SCHEME_RE = /^(?:data|https?):/i
const UNC_OR_DEVICE_PATH_RE = /^(?:\\\\|\/\/)/

function isAllowedImageUrl(url: string): boolean {
  // Strip ASCII C0 controls and whitespace to match WHATWG URL normalization (Node URL / Rust url).
  let normalized = ''
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i)
    if (code > 0x20) {
      normalized += url[i]
    }
  }
  return ALLOWED_IMAGE_URL_SCHEME_RE.test(normalized)
}

function uncSharePrefix(value: string): string | null {
  if (!UNC_OR_DEVICE_PATH_RE.test(value)) {
    return null
  }
  const normalized = value.replaceAll('/', '\\').replace(/^\\+/, '')
  const parts = normalized.split('\\').filter(Boolean)
  return parts.length >= 2 ? `\\\\${parts[0].toLowerCase()}\\${parts[1].toLowerCase()}` : '\\\\'
}

type BlockLike =
  | { type: 'image-ref'; path?: string; url?: string }
  | { type: 'text'; text: string }
  | { type: string }

type ExistingAttachmentAllowlist = {
  paths?: ReadonlySet<string>
  urls?: ReadonlySet<string>
}

function isImageRefBlock(
  block: BlockLike
): block is { type: 'image-ref'; path?: string; url?: string } {
  return block.type === 'image-ref'
}

export function confinedTeammateScopeOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  const scope = context.callerScope
  if (scope?.kind !== 'bot-share' || scope.viewedBy === 'owner') {
    return null
  }
  return scope.member === true || scope.workspaceTier !== true || scope.chatOnly === true
    ? scope
    : null
}

async function resolveBotHomeRealRoot(
  context: Pick<RpcContext, 'runtime'>,
  scope: Pick<BotShareCallerScope, 'botId'>
): Promise<string | null> {
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === scope.botId)
  if (!bot) {
    return null
  }
  const target = await context.runtime.parts.commands
    .resolveRuntimeFileTarget(folderWorkspaceKey(bot.folderWorkspaceId))
    .catch(() => null)
  if (!target || target.executionHostId !== 'local') {
    return null
  }
  return realpath(target.worktree.path).catch(() => null)
}

async function isInsideBotHome(realRoot: string, filePath: string): Promise<boolean> {
  if (!isAbsolute(filePath)) {
    return false
  }
  // Refuse UNC/device paths before realpath so a Windows host never initiates an outbound SMB probe.
  const targetUnc = uncSharePrefix(filePath)
  if (targetUnc !== null && targetUnc !== uncSharePrefix(realRoot)) {
    return false
  }
  const realTarget = await realpath(filePath).catch(() => null)
  if (!realTarget) {
    return false
  }
  const within = relative(realRoot, realTarget)
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    return false
  }
  const info = await stat(realTarget).catch(() => null)
  return info?.isFile() === true
}

async function isAllowedStorePath(
  context: Pick<RpcContext, 'runtime'>,
  scope: BotShareCallerScope,
  filePath: string
): Promise<boolean> {
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return false
  }
  const stored = parseAgentSessionAttachmentStorePath(store.rootDir, filePath)
  if (!stored || store.isUploadInFlight(stored.uploadId)) {
    return false
  }
  const claimed = await store.claimingSessions(filePath)
  if (
    claimed.length > 0 &&
    !claimed.some((sessionId) => botShareReachesSession(context.runtime, scope, sessionId))
  ) {
    return false
  }
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(filePath)
  } catch (error) {
    // Only a genuinely missing store file falls through to existing expired/retry handling.
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return false
  }
  const storeRealRoot = await realpath(store.rootDir).catch(() => null)
  const realFile = storeRealRoot ? await realpath(filePath).catch(() => null) : null
  return storeRealRoot !== null && realFile === join(storeRealRoot, stored.uploadId, stored.name)
}

/** Ensures confined teammates (`member`, `chats-only`, `chatOnly`) can reference only session-allowed
 *  attachment-store files or (for non-`chatOnly` desktop teammates) files inside the shared bot's Home. */
export async function assertConfinedTeammateAttachmentPaths(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>,
  paths: readonly string[],
  allowedExistingPaths?: ReadonlySet<string>
): Promise<void> {
  const scope = confinedTeammateScopeOf(context)
  if (!scope || paths.length === 0) {
    return
  }
  let botHomeRootPromise: Promise<string | null> | undefined
  for (const filePath of paths) {
    if (allowedExistingPaths?.has(filePath)) {
      continue
    }
    if (await isAllowedStorePath(context, scope, filePath)) {
      continue
    }
    if (!scope.chatOnly) {
      botHomeRootPromise ??= resolveBotHomeRealRoot(context, scope)
      const homeRealRoot = await botHomeRootPromise
      if (homeRealRoot && (await isInsideBotHome(homeRealRoot, filePath))) {
        continue
      }
    }
    throw new InvalidArgumentError(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
  }
}

export async function assertConfinedTeammateImageBlocks(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>,
  blocks: readonly BlockLike[],
  existing?: ExistingAttachmentAllowlist
): Promise<void> {
  const scope = confinedTeammateScopeOf(context)
  if (!scope) {
    return
  }
  const paths: string[] = []
  for (const block of blocks) {
    if (!isImageRefBlock(block)) {
      continue
    }
    if (
      block.url !== undefined &&
      !existing?.urls?.has(block.url) &&
      !isAllowedImageUrl(block.url)
    ) {
      throw new InvalidArgumentError(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
    }
    if (block.path !== undefined) {
      paths.push(block.path)
    }
  }
  await assertConfinedTeammateAttachmentPaths(context, paths, existing?.paths)
}

export function collectImageRefAllowlist(
  blocks: readonly BlockLike[] | undefined
): ExistingAttachmentAllowlist {
  const paths = new Set<string>()
  const urls = new Set<string>()
  for (const block of blocks ?? []) {
    if (!isImageRefBlock(block)) {
      continue
    }
    if (block.path !== undefined) {
      paths.add(block.path)
    }
    if (block.url !== undefined) {
      urls.add(block.url)
    }
  }
  return { paths, urls }
}
