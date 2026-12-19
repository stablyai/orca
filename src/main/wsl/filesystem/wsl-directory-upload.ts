/** D1: prefer guest-mounted source, otherwise stream tar. Stage and verify Windows-side digests before per-file atomic promotion; serialize with flock when available. */
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { parseWslUncPath, toLinuxPath } from '../../../shared/file-access/wsl-paths'
import type { RemoteInstallTransport } from '../../managed-server/install/remote-install-transport'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { REMOTE_INSTALL_TIMEOUT_MS } from '../../managed-server/install/remote-deploy-timing'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  collectLocalUploadPlan,
  type LocalUploadPlan
} from '../../ssh/system-transport/file-transfer/system-ssh-file-transfer'
import {
  buildUstarOrPaxEntryHeaders,
  USTAR_BLOCK_BYTES,
  ustarPaddingBytes
} from '../../archive/ustar-entry-header'

export const WSL_GUEST_SOURCE_UNAVAILABLE = 'ORCA_WSL_GUEST_SOURCE_UNAVAILABLE'
export const WSL_UPLOAD_PROMOTED = 'ORCA_WSL_UPLOAD_PROMOTED'

type UploadOptions = { signal?: AbortSignal; privatePayload?: boolean }

/** Where the guest sees `localDir`, or null when only a stream can carry it there. */
export function wslGuestSourcePath(localDir: string, distro: string): string | null {
  const unc = process.platform === 'win32' ? parseWslUncPath(localDir) : null
  if (unc) {
    // Another distro's files are not mounted in this one.
    return unc.distro.toLowerCase() === distro.toLowerCase() ? unc.linuxPath : null
  }
  // Drive letters only: a UNC share or mapped network drive has no /mnt automount.
  return /^[A-Za-z]:[\\/]/.test(localDir) ? toLinuxPath(localDir) : null
}

// Successful scripts must reach execCommand's stdout end fence; never exit early.
function stageFromGuestPathCommand(source: string, stage: string): string {
  return [
    `source=${quotePosixShell(source)}; stage=${quotePosixShell(stage)}`,
    'if [ -d "$source" ]; then',
    '  { mkdir -p "$stage" && cp -R "$source/." "$stage/"; } || { rm -rf "$stage"; false; }',
    'else',
    `  echo ${WSL_GUEST_SOURCE_UNAVAILABLE}`,
    'fi'
  ].join('\n')
}

function stageFromTarCommand(stage: string): string {
  return [
    `stage=${quotePosixShell(stage)}`,
    // `-o`: files belong to whoever extracts them, not to the archive's uid 0.
    '{ mkdir -p "$stage" && tar -x -o -f - -C "$stage"; } || { rm -rf "$stage"; false; }'
  ].join('\n')
}

function verifyDigestStatements(hasFiles: boolean): string[] {
  return hasFiles
    ? [
        '(cd "$stage" && sha256sum -c - >/dev/null) ||',
        "  { echo 'staged upload failed its digest check' >&2; exit 1; }"
      ]
    : []
}

/** Reads the digest manifest from stdin; the stage is removed whatever the outcome. */
function verifyAndPromoteCommand(stage: string, dest: string, hasFiles: boolean): string {
  return [
    `stage=${quotePosixShell(stage)}; dest=${quotePosixShell(dest)}`,
    `trap 'rm -rf "$stage"' EXIT`,
    ...verifyDigestStatements(hasFiles),
    // Use flock when available to serialize destination uploads; each rename remains atomic.
    'if command -v flock >/dev/null 2>&1; then exec 9<"$dest" && flock 9 || exit 1; fi',
    '(cd "$stage" && find . -mindepth 1 -type d) | while IFS= read -r p; do',
    '  mkdir -p "$dest/$p" || exit 1',
    'done || exit 1',
    '(cd "$stage" && find . ! -type d) | while IFS= read -r p; do',
    '  mv -f "$stage/$p" "$dest/$p" || exit 1',
    'done || exit 1',
    `echo ${WSL_UPLOAD_PROMOTED}`
  ].join('\n')
}

function assertManifestSafePath(path: string): void {
  // Reject sha256sum-escaped names and newlines that would split promotion records.
  if (/[\n\r\\]/.test(path)) {
    throw new Error(`Unsupported upload path: ${JSON.stringify(path)}`)
  }
}

async function openPlannedFile(localPath: string): ReturnType<typeof open> {
  const handle = await open(localPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  const stat = await handle.stat()
  if (!stat.isFile()) {
    await handle.close()
    throw new Error(`Unsupported upload source: ${localPath}`)
  }
  return handle
}

async function digestManifest(plan: LocalUploadPlan, signal?: AbortSignal): Promise<string> {
  const lines: string[] = []
  for (const file of plan.files) {
    signal?.throwIfAborted()
    assertManifestSafePath(file.remotePath)
    const handle = await openPlannedFile(file.localPath)
    try {
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        hash.update(chunk)
      }
      lines.push(`${hash.digest('hex')}  ${file.remotePath}\n`)
    } finally {
      await handle.close()
    }
  }
  return lines.join('')
}

const TAR_ERROR_PREFIX = 'wsl-upload'

async function* tarStream(plan: LocalUploadPlan, signal?: AbortSignal): AsyncGenerator<Buffer> {
  for (const directory of plan.directories) {
    if (directory !== '.') {
      yield* buildUstarOrPaxEntryHeaders(
        { path: directory, size: 0, mode: 0o755, type: 'directory' },
        TAR_ERROR_PREFIX
      )
    }
  }
  for (const file of plan.files) {
    signal?.throwIfAborted()
    const handle = await openPlannedFile(file.localPath)
    try {
      const stat = await handle.stat()
      // Windows lacks execute bits; match /mnt-copy mode with 0755.
      const mode = process.platform === 'win32' ? 0o755 : stat.mode & 0o777
      yield* buildUstarOrPaxEntryHeaders(
        { path: file.remotePath, size: stat.size, mode, type: 'file' },
        TAR_ERROR_PREFIX
      )
      let written = 0
      if (stat.size > 0) {
        for await (const chunk of handle.createReadStream({
          autoClose: false,
          start: 0,
          end: stat.size - 1
        })) {
          written += chunk.length
          yield chunk
        }
      }
      // Reject shrinking files before their size mismatch corrupts later tar headers.
      if (written !== stat.size) {
        throw new Error(`File changed during upload: ${file.localPath}`)
      }
      const padding = ustarPaddingBytes(stat.size)
      if (padding > 0) {
        yield Buffer.alloc(padding)
      }
    } finally {
      await handle.close()
    }
  }
  yield Buffer.alloc(USTAR_BLOCK_BYTES * 2)
}

/** `guestSource` is `wslGuestSourcePath(localDir, distro)`: where the guest may read it directly. */
export async function uploadDirectoryIntoWsl(
  conn: RemoteInstallTransport,
  localDir: string,
  guestSource: string | null,
  remoteDir: string,
  options?: UploadOptions
): Promise<void> {
  const signal = options?.signal
  const plan = await collectLocalUploadPlan(
    localDir,
    '.',
    getRemoteHostPlatform('linux-x64'),
    signal
  )
  const manifest = await digestManifest(plan, signal)
  const stage = options?.privatePayload
    ? remoteDir
    : `${remoteDir.replace(/\/+$/, '')}/.orca-upload-${randomBytes(8).toString('hex')}`
  // Cold runtime deployment exceeds the 30s probe default; use the deploy timeout.
  const execOptions = { signal, timeoutMs: REMOTE_INSTALL_TIMEOUT_MS }
  const stagedFromGuest =
    guestSource !== null &&
    (await execCommand(conn, stageFromGuestPathCommand(guestSource, stage), execOptions)).trim() !==
      WSL_GUEST_SOURCE_UNAVAILABLE
  if (!stagedFromGuest) {
    await execCommand(conn, stageFromTarCommand(stage), {
      ...execOptions,
      stdin: Readable.from(tarStream(plan, signal))
    })
  }
  const promoted = await execCommand(
    conn,
    options?.privatePayload
      ? [
          `stage=${quotePosixShell(stage)}`,
          // Sample mkdir beside the private payload so default ACLs take precedence over the umask.
          'ref="$stage/../.dir-mode"',
          'mkdir "$ref" && mode=$(stat -c %a "$ref") && rmdir "$ref" || exit 1',
          'find "$stage" -type d -exec chmod "$mode" {} + || exit 1',
          ...verifyDigestStatements(plan.files.length > 0),
          `echo ${WSL_UPLOAD_PROMOTED}`
        ].join('\n')
      : verifyAndPromoteCommand(stage, remoteDir, plan.files.length > 0),
    {
      ...execOptions,
      stdin: Readable.from([Buffer.from(manifest)])
    }
  )
  if (promoted.trim().split('\n').at(-1) !== WSL_UPLOAD_PROMOTED) {
    throw new Error(`The distro did not confirm the upload into ${remoteDir}`)
  }
}
