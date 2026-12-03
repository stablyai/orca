import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'

const scriptLimit = 1024 * 1024
const scriptUpdates = new Map<string, Promise<void>>()

// Darwin rejects symlinks in every path component with O_NOFOLLOW_ANY (not exposed by Node).
export const commandNoFollowAny = 0x20000000

export const supportsWorkspaceCommandHost = () =>
  process.platform === 'darwin' && process.arch === 'arm64'

export async function exactWorkspacePath(root: string, path: string, missing = false) {
  const candidate = join(root, path)
  const checked = missing ? dirname(candidate) : candidate
  const actual = await realpath(checked)
  if (actual !== checked) {
    throw new Error('pipeline_command_workspace_path')
  }
  return candidate
}

export async function hashCommandFile(
  path: string,
  limit: number,
  mode: 'program' | 'script' | 'artifact',
  update?: { sha256: string; text: string; assertWorkspace: () => Promise<void> }
) {
  const named = await lstat(path)
  if (!named.isFile()) {
    throw new Error('pipeline_command_file_invalid')
  }
  const access = update ? constants.O_RDWR : constants.O_RDONLY
  const noFollow =
    mode === 'script' && supportsWorkspaceCommandHost() ? commandNoFollowAny : constants.O_NOFOLLOW
  const file = await open(path, access | noFollow | constants.O_NONBLOCK)
  try {
    const before = await file.stat()
    if (
      !before.isFile() ||
      before.dev !== named.dev ||
      before.ino !== named.ino ||
      before.size > limit ||
      ((mode === 'artifact' || update) && before.nlink !== 1)
    ) {
      throw new Error('pipeline_command_file_invalid')
    }
    const buffer = Buffer.alloc(Math.min(65536, before.size + 1))
    const script = mode === 'script' ? Buffer.alloc(before.size) : undefined
    const hash = createHash('sha256')
    let offset = 0
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      if (bytesRead === 0) {
        break
      }
      if (
        offset === 0 &&
        mode === 'program' &&
        (bytesRead < 4 || ![0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(buffer.readUInt32BE()))
      ) {
        throw new Error('pipeline_command_program_format')
      }
      if (offset + bytesRead > before.size) {
        throw new Error('pipeline_command_file_changed')
      }
      hash.update(buffer.subarray(0, bytesRead))
      if (script) {
        buffer.copy(script, offset, 0, bytesRead)
      }
      offset += bytesRead
    }
    const after = await file.stat()
    const namedAfter = await lstat(path)
    if (
      offset !== before.size ||
      after.size !== offset ||
      after.ctimeMs !== before.ctimeMs ||
      namedAfter.dev !== after.dev ||
      namedAfter.ino !== after.ino ||
      (await realpath(path)) !== path
    ) {
      throw new Error('pipeline_command_file_changed')
    }
    const sha256 = hash.digest('hex')
    if (update) {
      if (!script || sha256 !== update.sha256) {
        throw new Error('pipeline_command_script_changed')
      }
      decodeCommandScript(script)
      await update.assertWorkspace()
      await writeVerifiedScript(file, path, before, Buffer.from(update.text))
    }
    return { bytes: offset, sha256, script }
  } finally {
    await file.close()
  }
}

async function writeVerifiedScript(file: FileHandle, path: string, before: Stats, bytes: Buffer) {
  const [current, named, actual] = await Promise.all([file.stat(), lstat(path), realpath(path)])
  if (
    current.ctimeMs !== before.ctimeMs ||
    current.size !== before.size ||
    current.nlink !== 1 ||
    current.dev !== named.dev ||
    current.ino !== named.ino ||
    actual !== path
  ) {
    throw new Error('pipeline_command_script_changed')
  }
  // Write through the verified descriptor so a replacement path cannot redirect the write.
  await file.writeFile(bytes)
  await file.truncate(bytes.length)
}

export function decodeCommandScript(bytes: Uint8Array) {
  try {
    if (
      bytes.some((byte) => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)
    ) {
      throw new Error('binary')
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('pipeline_command_script_binary')
  }
}

export async function readWorkspaceCommandScript(root: string, path: string) {
  return hashCommandFile(await exactWorkspacePath(root, path), scriptLimit, 'script')
}

export async function updateWorkspaceCommandScript(
  root: string,
  path: string,
  update: { sha256: string; text: string; assertWorkspace: () => Promise<void> }
) {
  const candidate = await exactWorkspacePath(root, path)
  return runKeyedSerializedOperation(scriptUpdates, candidate, () =>
    hashCommandFile(candidate, scriptLimit, 'script', update)
  )
}
