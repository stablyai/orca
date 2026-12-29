// Validated bot preset bundle loader.
// Rejects missing/corrupted/symlink-escaping files before any bot record or folder is created.
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import {
  BOT_PRESET_MANIFEST_FILE,
  BOT_PRESET_MAX_TEXT_BYTES,
  BOT_PRESET_MAX_TOTAL_BYTES,
  BotPresetManifestSchema,
  isSafePresetRelativePath,
  validatePresetAvatarPng,
  type BotPresetManifest
} from '#shared/bots/bot-trusted-app'

export class BotPresetError extends Error {
  constructor(
    readonly code: 'bot_preset_invalid' | 'bot_preset_digest_mismatch',
    message: string
  ) {
    super(message)
    this.name = 'BotPresetError'
  }
}

export type LoadedPresetWorker = {
  role: string
  file: string
  scope?: string
  skills: string[]
  text: string
  sha256: string
  bytes: number
}

export type LoadedPresetAvatar = {
  path: string
  bytes: Buffer
  sha256: string
  width: number
  height: number
}

export type LoadedBotPresetBundle = {
  manifest: BotPresetManifest
  soul: { path: string; text: string; sha256: string; bytes: number }
  system: { path: string; text: string; sha256: string; bytes: number } | null
  avatar: LoadedPresetAvatar | null
  workers: Record<string, LoadedPresetWorker>
  files: Record<string, { sha256: string; bytes: number }>
  digest: string
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function computeCanonicalPresetDigest(
  files: Readonly<Record<string, { sha256: string; bytes: number }>>
): string {
  const entries = Object.keys(files)
    .sort()
    .map((key) => `${key}:${files[key]!.sha256}`)
  return sha256Hex(entries.join('\n'))
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = relative(rootRealPath, candidateRealPath)
  return Boolean(rel) && !rel.startsWith('..') && !rel.startsWith(sep) && !rel.includes(':')
}

/** Reads a regular non-symlink file strictly contained inside `rootRealPath`. */
async function readContainedRegularFile(
  rootRealPath: string,
  relPosixPath: string,
  maxBytes: number
): Promise<Buffer> {
  if (!isSafePresetRelativePath(relPosixPath)) {
    throw new BotPresetError('bot_preset_invalid', `Unsafe preset path: "${relPosixPath}".`)
  }
  const fullPath = join(rootRealPath, ...relPosixPath.split('/'))
  let fileStat
  try {
    fileStat = await lstat(fullPath)
  } catch {
    throw new BotPresetError('bot_preset_invalid', `Missing preset file: "${relPosixPath}".`)
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset entry "${relPosixPath}" must be a regular file (symlinks are not allowed).`
    )
  }
  const resolved = await realpath(fullPath).catch(() => null)
  if (!resolved || !isInsideRoot(rootRealPath, resolved)) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset entry "${relPosixPath}" escapes the preset directory.`
    )
  }
  if (fileStat.size <= 0 || fileStat.size > maxBytes) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset file "${relPosixPath}" is empty or exceeds size limit (${maxBytes} bytes).`
    )
  }
  return readFile(resolved)
}

function decodeNonEmptyUtf8(bytes: Buffer, label: string): string {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text: string
  try {
    text = decoder.decode(bytes)
  } catch {
    throw new BotPresetError('bot_preset_invalid', `Preset file "${label}" is not valid UTF-8.`)
  }
  if (!text.trim()) {
    throw new BotPresetError('bot_preset_invalid', `Preset file "${label}" is empty.`)
  }
  return text
}

/** Loads and validates a preset bundle directory before any bot creation begins. */
export async function loadAndValidateBotPresetBundle(
  presetDir: string,
  options?: { expectedDigest?: string }
): Promise<LoadedBotPresetBundle> {
  let rootRealPath: string
  try {
    const dirStat = await lstat(presetDir)
    if (!dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
      throw new Error('not_dir')
    }
    rootRealPath = await realpath(presetDir)
    const realStat = await lstat(rootRealPath)
    if (!realStat.isDirectory()) {
      throw new Error('not_dir')
    }
  } catch {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset directory does not exist or is unreadable: "${presetDir}".`
    )
  }

  let totalBytes = 0
  const files: Record<string, { sha256: string; bytes: number }> = {}
  const recordFile = (relPath: string, bytes: Buffer): string => {
    totalBytes += bytes.byteLength
    if (totalBytes > BOT_PRESET_MAX_TOTAL_BYTES) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset bundle exceeds total size cap (${BOT_PRESET_MAX_TOTAL_BYTES} bytes).`
      )
    }
    const sha256 = sha256Hex(bytes)
    files[relPath] = { sha256, bytes: bytes.byteLength }
    return sha256
  }

  const manifestBytes = await readContainedRegularFile(
    rootRealPath,
    BOT_PRESET_MANIFEST_FILE,
    BOT_PRESET_MAX_TEXT_BYTES
  )
  recordFile(BOT_PRESET_MANIFEST_FILE, manifestBytes)
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(decodeNonEmptyUtf8(manifestBytes, BOT_PRESET_MANIFEST_FILE))
  } catch (error) {
    if (error instanceof BotPresetError) {
      throw error
    }
    throw new BotPresetError('bot_preset_invalid', 'Preset manifest.json is not valid JSON.')
  }
  const parsedManifest = BotPresetManifestSchema.safeParse(rawManifest)
  if (!parsedManifest.success) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset manifest.json failed validation: ${parsedManifest.error.issues[0]?.message ?? 'invalid schema'}.`
    )
  }
  const manifest = parsedManifest.data

  const soulBytes = await readContainedRegularFile(
    rootRealPath,
    manifest.soul,
    BOT_PRESET_MAX_TEXT_BYTES
  )
  const soulText = decodeNonEmptyUtf8(soulBytes, manifest.soul)
  const soulSha = recordFile(manifest.soul, soulBytes)

  let system: LoadedBotPresetBundle['system'] = null
  if (manifest.system) {
    const sysBytes = await readContainedRegularFile(
      rootRealPath,
      manifest.system,
      BOT_PRESET_MAX_TEXT_BYTES
    )
    const sysText = decodeNonEmptyUtf8(sysBytes, manifest.system)
    const sysSha = recordFile(manifest.system, sysBytes)
    system = { path: manifest.system, text: sysText, sha256: sysSha, bytes: sysBytes.byteLength }
  }

  let avatar: LoadedPresetAvatar | null = null
  if (manifest.avatar) {
    const avatarBytes = await readContainedRegularFile(
      rootRealPath,
      manifest.avatar,
      BOT_PRESET_MAX_TOTAL_BYTES
    )
    const dims = validatePresetAvatarPng(avatarBytes)
    if (!dims) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset avatar "${manifest.avatar}" must be a valid square PNG (128x128 to 2000x2000, <= 2MB).`
      )
    }
    const avatarSha = recordFile(manifest.avatar, avatarBytes)
    avatar = {
      path: manifest.avatar,
      bytes: avatarBytes,
      sha256: avatarSha,
      width: dims.width,
      height: dims.height
    }
  }

  const workers: Record<string, LoadedPresetWorker> = {}
  for (const [role, entry] of Object.entries(manifest.workers ?? {})) {
    const workerBytes = await readContainedRegularFile(
      rootRealPath,
      entry.file,
      BOT_PRESET_MAX_TEXT_BYTES
    )
    const workerText = decodeNonEmptyUtf8(workerBytes, entry.file)
    const workerSha = recordFile(entry.file, workerBytes)
    workers[role] = {
      role,
      file: entry.file,
      ...(entry.scope ? { scope: entry.scope } : {}),
      skills: [...entry.skills],
      text: workerText,
      sha256: workerSha,
      bytes: workerBytes.byteLength
    }
  }

  const digest = computeCanonicalPresetDigest(files)
  if (options?.expectedDigest && options.expectedDigest !== digest) {
    throw new BotPresetError(
      'bot_preset_digest_mismatch',
      `Preset bundle digest mismatch: expected ${options.expectedDigest}, got ${digest}.`
    )
  }

  return {
    manifest,
    soul: { path: manifest.soul, text: soulText, sha256: soulSha, bytes: soulBytes.byteLength },
    system,
    avatar,
    workers,
    files,
    digest
  }
}
