import { lstat } from 'node:fs/promises'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '#shared/errors/error-message'
import { getSystemSshBuildArgsFromOperationOptions } from '../system-ssh-args'
import { spawnSystemSshCommand } from '../system-ssh-command'
import {
  awaitWithSystemSshAbort,
  SystemSshCommandExitError,
  throwIfAborted,
  waitForChannelClose
} from '../system-ssh-operation-lifecycle'
import {
  isSftpPathUnsupportedError,
  isSftpRefusalBeforeStaging,
  isSftpUnavailableError,
  runSftpBatch
} from './system-ssh-sftp-transfer'
import { quoteSftpBatchArgument, toSftpRemotePath } from './system-ssh-sftp-path'
import { getWindowsRemoteWriteCapabilities } from './system-ssh-windows-write-capabilities'
import {
  makeWindowsDiscardStagedFileCommand,
  makeWindowsDiscardStagedTreeCommand,
  makeWindowsPublishStagedFileCommand,
  makeWindowsPublishStagedTreeCommand,
  makeWindowsStagingPath,
  makeWindowsTreeStagingSuffix,
  makeWindowsWriteFileCommand,
  windowsRemoteAncestorDirectories,
  type WindowsPublishMode
} from './system-ssh-windows-file-write'

/** No Windows stdin write should ever outlive this; a wedged PowerShell never closes on its own. */
export const WINDOWS_STDIN_WRITE_TIMEOUT_MS = 60_000

/** Damage bound only: 32KiB still hung 15/120 under load on Windows 11/OpenSSH 10.0p2. The defect is per read; smaller chunks add risky execs rather than guarantee safety. */
export const WINDOWS_STDIN_WRITE_CHUNK_BYTES = 32 * 1024

type WindowsWriteOptions = Parameters<typeof getSystemSshBuildArgsFromOperationOptions>[0] & {
  signal?: AbortSignal
  append?: boolean
  exclusive?: boolean
}

/** Bytes to write, plus a way to present them to sftp, which can only send a local file. */
export type WindowsWriteSource = {
  totalBytes: number
  readChunk: (offset: number, maxBytes: number) => Promise<Buffer>
  withLocalFile: <T>(send: (localPath: string) => Promise<T>) => Promise<T>
}

function publishMode(options: WindowsWriteOptions): WindowsPublishMode {
  return options.append ? 'append' : options.exclusive === true ? 'exclusive' : 'create'
}

/** Prefer SFTP (no remote stdin), then PowerShell 7, then bounded unreliable 5.1. On Windows 11/OpenSSH 10.0p2, SFTP sent 1.9MB in median 315ms while chunked 5.1 completed 0/6. Stage uniquely before publish so retries avoid predecessor locks. */
export async function writeWindowsRemoteFile(
  target: SshTarget,
  remotePath: string,
  source: WindowsWriteSource,
  options: WindowsWriteOptions
): Promise<void> {
  throwIfAborted(options.signal)
  const capabilities = getWindowsRemoteWriteCapabilities(target)
  await capabilities.runWithFallback(
    'sftp-subsystem',
    () => writeViaSftp(target, remotePath, source, options),
    () => writeViaRemoteStdin(target, remotePath, source, options),
    isSftpUnavailableError
  )
}

/** All transports share unique staging and best-effort cleanup of unused uploads after failed publish. */
async function stageThenPublish(
  target: SshTarget,
  remotePath: string,
  options: WindowsWriteOptions,
  stage: (stagingPath: string) => Promise<void>,
  nothingStaged: (error: unknown) => boolean = () => false
): Promise<void> {
  const stagingPath = makeWindowsStagingPath(remotePath)
  try {
    await stage(stagingPath)
    await publishStagedWrite(target, stagingPath, remotePath, options)
  } catch (error) {
    // No bytes moved on refusal; avoid a pointless cleanup round trip.
    if (!nothingStaged(error)) {
      await discardStagedWrite(target, stagingPath, options)
    }
    throw error
  }
}

/** Path refusal falls back for this write only; a host-wide cache verdict would degrade unrelated later paths. */
async function writeViaSftp(
  target: SshTarget,
  remotePath: string,
  source: WindowsWriteSource,
  options: WindowsWriteOptions
): Promise<void> {
  try {
    const mkdirs = makeSftpDirectoryCommands(windowsRemoteAncestorDirectories(remotePath))
    await stageThenPublish(
      target,
      remotePath,
      options,
      (stagingPath) =>
        source.withLocalFile((localPath) =>
          // One round trip: the parent chain and the payload travel in the same batch.
          runSftpBatch(target, [...mkdirs, makeSftpPutCommand(localPath, stagingPath)], options)
        ),
      isSftpRefusalBeforeStaging
    )
  } catch (error) {
    if (!isSftpPathUnsupportedError(error)) {
      throw error
    }
    await writeViaRemoteStdin(target, remotePath, source, options)
  }
}

/** Prefix mkdir with - so an already-existing directory does not abort the idempotent batch. */
function makeSftpDirectoryCommands(directories: readonly string[]): string[] {
  return directories.map(
    (directory) => `-mkdir ${quoteSftpBatchArgument(toSftpRemotePath(directory))}`
  )
}

function makeSftpPutCommand(localPath: string, remotePath: string): string {
  return `put ${quoteSftpBatchArgument(localPath)} ${quoteSftpBatchArgument(toSftpRemotePath(remotePath))}`
}

type WindowsUploadPlan = {
  directories: readonly string[]
  files: readonly { localPath: string; remotePath: string }[]
}

/** Upload a folder on one sftp session; a session per file repeats the SSH handshake (#103093). */
export async function writeWindowsRemoteTreeViaSftp(
  target: SshTarget,
  remoteDir: string,
  { directories, files }: WindowsUploadPlan,
  options: WindowsWriteOptions
): Promise<void> {
  const suffix = makeWindowsTreeStagingSuffix()
  const commands = [
    ...makeSftpDirectoryCommands([...windowsRemoteAncestorDirectories(remoteDir), ...directories]),
    ...files.map((file) => makeSftpPutCommand(file.localPath, `${file.remotePath}${suffix}`))
  ]
  const sources = await describeUploadSources(files)
  try {
    await runSftpBatch(target, commands, options)
    if ((await describeUploadSources(files)) !== sources) {
      throw new Error(`Files changed during upload to ${remoteDir}`)
    }
    const publish = makeWindowsPublishStagedTreeCommand(remoteDir, suffix, files.length)
    await runWindowsCommandWithoutStdin(target, publish, `publish ${remoteDir}`, options)
  } catch (error) {
    if (!isSftpRefusalBeforeStaging(error)) {
      const discard = makeWindowsDiscardStagedTreeCommand(remoteDir)
      await runWindowsCommandWithoutStdin(target, discard, `discard ${remoteDir}`, {
        ...options,
        signal: undefined
      }).catch(() => {})
    }
    throw error
  }
}

async function describeUploadSources(files: WindowsUploadPlan['files']): Promise<string> {
  const sources: string[] = []
  for (const { localPath } of files) {
    const source = await lstat(localPath)
    if (!source.isFile()) {
      throw new Error(`Unsupported upload source: ${localPath}`)
    }
    sources.push(`${source.dev}:${source.ino}:${source.size}:${source.mtimeMs}`)
  }
  return sources.join()
}

function writeViaRemoteStdin(
  target: SshTarget,
  remotePath: string,
  source: WindowsWriteSource,
  options: WindowsWriteOptions
): Promise<void> {
  const capabilities = getWindowsRemoteWriteCapabilities(target)
  return stageThenPublish(target, remotePath, options, (stagingPath) =>
    capabilities.runWithFallback(
      'pwsh',
      () => writeStdinChunks(target, stagingPath, source, options, 'pwsh.exe'),
      () => writeStdinChunks(target, stagingPath, source, options, 'powershell.exe'),
      isPwshUnavailableError
    )
  )
}

/** PowerShell 7 accepts the whole payload; chunk only unreliable 5.1 to bound damage, never as a safety guarantee. */
async function writeStdinChunks(
  target: SshTarget,
  stagingPath: string,
  source: WindowsWriteSource,
  options: WindowsWriteOptions,
  executable: 'powershell.exe' | 'pwsh.exe'
): Promise<void> {
  const chunkBytes =
    executable === 'pwsh.exe' ? Math.max(source.totalBytes, 1) : WINDOWS_STDIN_WRITE_CHUNK_BYTES
  let offset = 0
  // An empty write still has to run: it is what creates the staged file.
  do {
    const chunk = await source.readChunk(offset, chunkBytes)
    if (chunk.length === 0 && offset < source.totalBytes) {
      throw new Error(`Source ran short during upload of ${stagingPath}`)
    }
    await writeOneStdinChunk(
      target,
      stagingPath,
      chunk,
      { ...options, append: offset > 0, exclusive: false },
      offset,
      executable
    )
    offset += chunk.length
  } while (offset < source.totalBytes)
}

async function writeOneStdinChunk(
  target: SshTarget,
  stagingPath: string,
  chunk: Buffer,
  options: WindowsWriteOptions,
  offset: number,
  executable: 'powershell.exe' | 'pwsh.exe'
): Promise<void> {
  throwIfAborted(options.signal)
  const channel = spawnSystemSshCommand(
    target,
    makeWindowsWriteFileCommand(stagingPath, {
      append: options.append,
      exclusive: options.exclusive,
      executable
    }),
    { wrapCommand: false, ...getSystemSshBuildArgsFromOperationOptions(options) }
  )
  const closePromise = awaitWithSystemSshAbort(
    options.signal,
    () => channel.close(),
    waitForChannelClose(
      channel,
      `write ${stagingPath} at offset ${offset}`,
      WINDOWS_STDIN_WRITE_TIMEOUT_MS
    )
  ).catch((error: unknown) => {
    throw executable === 'powershell.exe' ? explainWindowsPowerShellStdinFailure(error) : error
  })
  if (!options.signal?.aborted) {
    channel.stdin.end(chunk)
  }
  await closePromise
}

/** Expose the host-side cause/remedy so users do not retry a network that cannot fix 5.1 stdin. */
export function explainWindowsPowerShellStdinFailure(error: unknown): unknown {
  const message = errorMessage(error)
  if (!/timed out/i.test(message)) {
    return error
  }
  return new Error(
    `${message}\nWindows PowerShell 5.1 can lose a redirected stdin permanently when a read finds it momentarily empty, so this write cannot be made reliable from the client. Enable the sftp subsystem on the host (sshd_config: "Subsystem sftp sftp-server.exe"), or install PowerShell 7, and Orca will use it automatically.`,
    { cause: error instanceof Error ? error : undefined }
  )
}

function isPwshUnavailableError(error: unknown): boolean {
  if (!(error instanceof SystemSshCommandExitError)) {
    return false
  }
  // 9009 (cmd.exe) and 127 (Git Bash) mean a missing command; other exits need the full diagnostic.
  const stderr = error.stderr.trim()
  return (
    error.exitCode === 9009 ||
    error.exitCode === 127 ||
    /^'pwsh\.exe' is not recognized as an internal or external command(?:,\r?\noperable program or batch file\.)?$/i.test(
      stderr
    ) ||
    /^CommandNotFoundException:[ \t]*pwsh\.exe$/i.test(stderr) ||
    isPowerShellMissingPwshDiagnostic(stderr)
  )
}

function isPowerShellMissingPwshDiagnostic(stderr: string): boolean {
  // NormalView wraps physical lines; its localized prose and category template are not identifiers.
  const record = stderr.replace(/\r?\n/g, '')
  const sections =
    /^pwsh\.exe[ \t]*:[ \t]*([^+]+)\+[ \t]*pwsh\.exe([ \t]+-[^~]*?)\+[ \t]*~{8}[ \t]*\+[ \t]*CategoryInfo[ \t]*:[ \t]*([^+]+)\+[ \t]*FullyQualifiedErrorId[ \t]*:[ \t]*CommandNotFoundException[ \t]*$/.exec(
      record
    )
  if (!sections) {
    return false
  }
  const prelude = sections[1] ?? ''
  const source = sections[2] ?? ''
  const category = sections[3] ?? ''
  return (
    !/\b[\w.-]+\.exe[ \t]*:/.test(prelude) &&
    /^[ \t]+-NoProfile[ \t]+-NonInteractive[ \t]+-(?:Command[ \t]+exit|EncodedCommand[ \t]+[A-Za-z0-9+/=]+(?:[ \t]*\.{3})?)[ \t]*$/.test(
      source
    ) &&
    category.match(/(?<![\w./\\-])pwsh\.exe(?![\w./\\-])/g)?.length === 1 &&
    category.match(/\bString\b/g)?.length === 1 &&
    category.match(/\bCommandNotFoundException\b/g)?.length === 1
  )
}

async function publishStagedWrite(
  target: SshTarget,
  stagingPath: string,
  remotePath: string,
  options: WindowsWriteOptions
): Promise<void> {
  await runWindowsCommandWithoutStdin(
    target,
    makeWindowsPublishStagedFileCommand(stagingPath, remotePath, publishMode(options)),
    `publish ${remotePath}`,
    options
  )
}

async function discardStagedWrite(
  target: SshTarget,
  stagingPath: string,
  options: WindowsWriteOptions
): Promise<void> {
  try {
    await runWindowsCommandWithoutStdin(
      target,
      makeWindowsDiscardStagedFileCommand(stagingPath),
      `discard ${stagingPath}`,
      { ...options, signal: undefined }
    )
  } catch {
    // Unique names make cleanup failure harmless; it proves nothing about abandoned-writer liveness.
  }
}

function runWindowsCommandWithoutStdin(
  target: SshTarget,
  command: string,
  label: string,
  options: WindowsWriteOptions
): Promise<void> {
  const channel = spawnSystemSshCommand(target, command, {
    wrapCommand: false,
    closeStdin: true,
    ...getSystemSshBuildArgsFromOperationOptions(options)
  })
  return awaitWithSystemSshAbort(
    options.signal,
    () => channel.close(),
    waitForChannelClose(channel, label, WINDOWS_STDIN_WRITE_TIMEOUT_MS)
  )
}
