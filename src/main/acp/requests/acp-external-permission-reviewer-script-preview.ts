// Security boundary: read-only bounded preview of local script files invoked by ACP execute requests.
// Prevents blind escalations on helper scripts (e.g. `node .../promote-master.mjs`) while staying strictly
// contained to workspace or chat-scratch roots, rejecting symlinks/hardlinks/sensitive files/binaries,
// and binding a SHA-256 digest to prevent session-cache TOCTOU drift.
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, relative, resolve, sep } from 'node:path'
import { isDescendantOrEqualAsync } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  openLocalRegularFile,
  readLocalFilePrefix
} from '../../filesystem/local-file-io/local-regular-file-read'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import * as workerApproval from './acp-antigravity-worker-orchestration-approval'
import { isRecord } from './acp-external-permission-reviewer-protocol'
import { tokenizeSimpleCommand } from './acp-simple-command-tokenizer'

const MAX_SCRIPT_PREVIEW_BYTES = 6 * 1024
const MAX_SCRIPT_STAT_BYTES = 256 * 1024

const SCRIPT_RUNNER_BINARIES: ReadonlySet<string> = new Set([
  'node',
  'tsx',
  'ts-node',
  'bun',
  'deno',
  'python',
  'python3',
  'sh',
  'bash',
  'zsh',
  'ruby',
  'perl',
  'pwsh',
  'powershell'
])

// Inline-eval flags mean the code is already in the command string rather than a local file.
const INLINE_EVAL_FLAGS: ReadonlySet<string> = new Set([
  '-e',
  '--eval',
  '-p',
  '--print',
  '-c',
  '-m',
  '-Command',
  '-command',
  '-EncodedCommand',
  '-encodedcommand'
])

// Flags that consume a following argument token before the script path.
const VALUE_TAKING_RUNNER_FLAGS: ReadonlySet<string> = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--conditions',
  '--env-file',
  '--env-file-if-exists',
  '--tsconfig',
  '-W',
  '-X',
  '-I'
])

const ALLOWED_SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.rb',
  '.pl',
  '.ps1'
])

const BLOCKED_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'node_modules'
])

const BLOCKED_FILE_PATTERNS = [
  /^\.env(?:\.|$)/iu,
  /^\.npmrc$/iu,
  /^\.netrc$/iu,
  /^\.pypirc$/iu,
  /\.(pem|key|p12|pfx|jks|kdbx|crt|cer)$/iu,
  /(^|[._-])(secret|secrets|credential|credentials|token|tokens|keychain|id_rsa|id_ed25519)([._-]|$)/iu
] as const

export type ExternalPermissionReviewScriptPreview = {
  rootKind: 'workspace' | 'scratch'
  relativePath: string
  bytes: number
  truncated: boolean
  sha256: string
  preview: string
}

function normalizedBinaryName(token: string, platform: NodeJS.Platform): string {
  const name = basename(platform === 'win32' ? token.replace(/\\/gu, '/') : token).toLowerCase()
  return platform === 'win32' ? name.replace(/\.(exe|cmd|bat)$/u, '') : name
}

/** Extracts a single candidate local script path from a simple execute command, or null if none/inline. */
export function extractExecutedLocalScriptPath(
  command: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const tokens = tokenizeSimpleCommand(command, platform)
  if (!tokens || tokens.length === 0) {
    return null
  }
  const first = tokens[0]!
  const bin = normalizedBinaryName(first, platform)
  if (SCRIPT_RUNNER_BINARIES.has(bin)) {
    let index = 1
    // `bun run <script>` / `deno run <script>`
    if ((bin === 'bun' || bin === 'deno') && tokens[index] === 'run') {
      index += 1
    }
    while (index < tokens.length) {
      const token = tokens[index]!
      if (token === '--') {
        index += 1
        break
      }
      if (INLINE_EVAL_FLAGS.has(token)) {
        return null
      }
      if (token.startsWith('-')) {
        if (VALUE_TAKING_RUNNER_FLAGS.has(token)) {
          index += 2
          continue
        }
        index += 1
        continue
      }
      break
    }
    const candidate = tokens[index]
    if (!candidate || candidate.includes('\0')) {
      return null
    }
    return candidate
  }
  // Direct relative/absolute script invocation (e.g. `./scripts/release.sh`).
  if (
    (first.includes('/') || (platform === 'win32' && first.includes('\\'))) &&
    !first.includes('\0')
  ) {
    return ALLOWED_SCRIPT_EXTENSIONS.has(extname(first).toLowerCase()) ? first : null
  }
  return null
}

function isSensitiveRelativePath(segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true
  }
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.includes(':')) {
      return true
    }
    const normalized = segment.replace(/[. ]+$/u, '').toLowerCase()
    if (BLOCKED_PATH_SEGMENTS.has(normalized)) {
      return true
    }
  }
  const fileName = segments.at(-1)!
  if (!ALLOWED_SCRIPT_EXTENSIONS.has(extname(fileName).toLowerCase())) {
    return true
  }
  return BLOCKED_FILE_PATTERNS.some((pattern) => pattern.test(fileName))
}

async function resolveContainedRoot(
  resolvedFilePath: string,
  roots: readonly { kind: 'workspace' | 'scratch'; path: string }[]
): Promise<{
  kind: 'workspace' | 'scratch'
  realRoot: string
  realFile: string
  relativePath: string
} | null> {
  let fileStat: Awaited<ReturnType<typeof lstat>>
  try {
    fileStat = await lstat(resolvedFilePath)
  } catch {
    return null
  }
  // Reject symlinks, non-regular files, hardlinks (nlink !== 1), and oversized files.
  if (
    fileStat.isSymbolicLink() ||
    !fileStat.isFile() ||
    fileStat.nlink !== 1 ||
    fileStat.size <= 0 ||
    fileStat.size > MAX_SCRIPT_STAT_BYTES
  ) {
    return null
  }
  let realFile: string
  try {
    realFile = await realpath(resolvedFilePath)
  } catch {
    return null
  }
  for (const root of roots) {
    let realRoot: string
    try {
      const rootStat = await lstat(root.path)
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        continue
      }
      realRoot = await realpath(root.path)
    } catch {
      continue
    }
    if (!(await isDescendantOrEqualAsync(realFile, realRoot)) || realFile === realRoot) {
      continue
    }
    const rel = relative(realRoot, realFile)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`)) {
      continue
    }
    const segments = rel.split(sep).filter(Boolean)
    if (isSensitiveRelativePath(segments)) {
      return null
    }
    const dirSegments = segments.slice(0, -1)
    if (
      dirSegments.length > 0 &&
      (await realFolderUnderRoot(root.path, realRoot, dirSegments)) !== 'real'
    ) {
      continue
    }
    return {
      kind: root.kind,
      realRoot,
      realFile,
      relativePath: segments.join('/')
    }
  }
  return null
}

/** Reads a strictly contained, bounded UTF-8 preview + SHA-256 digest of a local script invoked by an ACP execute request. */
export async function inspectExecutedLocalScriptPreview(
  request: RequestPermissionRequest,
  target: { cwd: string; scratchFolder?: string; platform?: NodeJS.Platform }
): Promise<ExternalPermissionReviewScriptPreview | null> {
  if (request.toolCall.kind !== 'execute' || !isRecord(request.toolCall.rawInput)) {
    return null
  }
  const command = workerApproval.readConsistentStringField(
    request.toolCall.rawInput,
    workerApproval.COMMAND_INPUT_KEYS,
    true
  )
  if (!command) {
    return null
  }
  const rawCwd = workerApproval.readConsistentStringField(
    request.toolCall.rawInput,
    workerApproval.CWD_INPUT_KEYS,
    false
  )
  if (rawCwd === null) {
    return null
  }
  const effectiveCwd = rawCwd && rawCwd.trim().length > 0 ? rawCwd.trim() : target.cwd.trim()
  if (!effectiveCwd) {
    return null
  }
  const candidate = extractExecutedLocalScriptPath(command, target.platform ?? process.platform)
  if (!candidate) {
    return null
  }
  const resolvedFile = resolve(effectiveCwd, candidate)
  const roots: { kind: 'workspace' | 'scratch'; path: string }[] = [
    { kind: 'workspace', path: target.cwd }
  ]
  if (target.scratchFolder && target.scratchFolder.trim()) {
    roots.push({ kind: 'scratch', path: target.scratchFolder.trim() })
  }
  const contained = await resolveContainedRoot(resolvedFile, roots)
  if (!contained) {
    return null
  }
  let opened: Awaited<ReturnType<typeof openLocalRegularFile>>
  try {
    opened = await openLocalRegularFile(contained.realFile)
  } catch {
    return null
  }
  try {
    // Re-verify opened descriptor stats to narrow TOCTOU window (must remain regular, nlink=1, bounded).
    if (
      !opened.stats.isFile() ||
      opened.stats.nlink !== 1 ||
      opened.stats.size > MAX_SCRIPT_STAT_BYTES
    ) {
      return null
    }
    const fullBytes = await readLocalFilePrefix(opened.handle, MAX_SCRIPT_STAT_BYTES)
    // Reject binary files containing NUL bytes.
    if (fullBytes.includes(0)) {
      return null
    }
    const sha256 = createHash('sha256').update(fullBytes).digest('hex')
    const truncated = fullBytes.length > MAX_SCRIPT_PREVIEW_BYTES
    const previewBuffer = truncated ? fullBytes.subarray(0, MAX_SCRIPT_PREVIEW_BYTES) : fullBytes
    const preview = previewBuffer.toString('utf8').replace(/\r\n/gu, '\n')
    return {
      rootKind: contained.kind,
      relativePath: contained.relativePath,
      bytes: fullBytes.length,
      truncated,
      sha256,
      preview
    }
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}
