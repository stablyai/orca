// Validated bot preset bundle loader.
// Rejects missing/corrupted/symlink-escaping files before any bot record or folder is created.
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { BOT_AVATAR_FILE } from '#shared/bot-avatar'
import {
  BOT_HOME_PRESET_RECEIPT_FILE,
  BOT_HOME_SYSTEM_FILE,
  BOT_PRESET_MANIFEST_FILE,
  BOT_PRESET_MAX_TEXT_BYTES,
  BOT_PRESET_MAX_TOTAL_BYTES,
  BotPresetManifestSchema,
  type BotPresetManifest
} from '#shared/bots/bot-trusted-app'
import { BotPresetError, readContainedRegularFile } from './bot-preset-fs'
import { validateDecodablePresetAvatarPng } from './bot-preset-png'

export { BotPresetError } from './bot-preset-fs'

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

const RESERVED_HOME_OUTPUT_PATHS = new Set([
  'soul.md',
  'memory.md',
  'bot.json',
  BOT_HOME_SYSTEM_FILE.toLowerCase(),
  BOT_HOME_PRESET_RECEIPT_FILE.toLowerCase(),
  BOT_AVATAR_FILE.toLowerCase()
])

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
    const dims = await validateDecodablePresetAvatarPng(avatarBytes)
    if (!dims) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset avatar "${manifest.avatar}" must be a valid decodable square PNG (128x128 to 2000x2000, <= 2MB).`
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
  const workerOutputPaths = new Set<string>()
  for (const [role, entry] of Object.entries(manifest.workers ?? {})) {
    const normalizedOutput = entry.file.toLowerCase()
    if (RESERVED_HOME_OUTPUT_PATHS.has(normalizedOutput)) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset worker "${role}" file "${entry.file}" collides with a reserved bot home file.`
      )
    }
    if (workerOutputPaths.has(normalizedOutput)) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset worker "${role}" file "${entry.file}" collides with another worker template.`
      )
    }
    workerOutputPaths.add(normalizedOutput)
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
