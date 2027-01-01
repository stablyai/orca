/** Stream a POSIX directory over an ssh2 exec channel via validated ustar/PAX tar instead of file-by-file SFTP. */
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { REMOTE_INSTALL_TIMEOUT_MS } from '../../managed-server/install/remote-deploy-timing'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { createSshOperationAbortError, type SshExecOptions } from '../connection/ssh-exec-options'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../remote-exec/remote-exec-command'
import { isWindowsRemoteHost, type RemoteHostPlatform } from '../remote-host/ssh-remote-platform'
import {
  createLocalTarStream,
  shouldCompressLocalTarTree,
  TarExecUnavailableError
} from './ssh-tar-local-source'
import { buildPaxProbeTarArchive, ZERO_EOF_BLOCKS } from './ssh-tar-ustar-format'

const TAR_EXEC_DONE = 'ORCA_TAR_EXEC_DONE'
const TAR_EXEC_UNAVAILABLE = 'ORCA_TAR_EXEC_UNAVAILABLE'
const TAR_EXEC_UNAVAILABLE_EXIT = 127

type Ssh2TarExecHost = {
  exec: (command: string, options?: SshExecOptions) => Promise<RemoteCommandChannel>
  usesSystemSshTransport: () => boolean
}

const PAX_PROBE_NAME = 'orca-pax-ok'

/** Encode a small binary buffer into a portable POSIX `sh` byte emitter with compact zero-run encoding. */
function encodePosixByteEmitter(buf: Buffer): string {
  const parts: string[] = []
  let i = 0
  while (i < buf.length) {
    if (buf[i] === 0) {
      let end = i
      while (end < buf.length && buf[end] === 0) {
        end += 1
      }
      const run = end - i
      if (run >= 32) {
        const blocks16 = Math.floor(run / 16)
        const rem = run % 16
        parts.push(
          `n=${blocks16}; while [ "$n" -gt 0 ]; do printf '${'\\000'.repeat(16)}'; n=$((n - 1)); done`
        )
        if (rem > 0) {
          parts.push(`printf '${'\\000'.repeat(rem)}'`)
        }
        i = end
        continue
      }
    }
    let oct = ''
    while (i < buf.length) {
      if (buf[i] === 0) {
        let zeros = 0
        while (i + zeros < buf.length && buf[i + zeros] === 0 && zeros < 32) {
          zeros += 1
        }
        if (zeros >= 32) {
          break
        }
      }
      oct += `\\${buf[i].toString(8).padStart(3, '0')}`
      i += 1
    }
    if (oct.length > 0) {
      parts.push(`printf '${oct}'`)
    }
  }
  return `(${parts.join('; ')})`
}

const EMPTY_TAR_RAW_EMIT = encodePosixByteEmitter(ZERO_EOF_BLOCKS)
const PAX_PROBE_RAW_EMIT = encodePosixByteEmitter(buildPaxProbeTarArchive(PAX_PROBE_NAME))

function makeRemoteTarExtractCommand(remoteDir: string, compress: boolean): string {
  const escapedDir = quotePosixShell(remoteDir)
  const toolCheck = compress
    ? 'command -v tar >/dev/null 2>&1 && command -v gzip >/dev/null 2>&1'
    : 'command -v tar >/dev/null 2>&1'
  // -o (--no-same-owner across GNU/BSD/BusyBox tar) keeps root SSH installs owned by the SSH user.
  const extractFlag = compress ? '-xzof' : '-xof'
  const listFlag = compress ? '-tzf' : '-tf'
  const compressStage = compress ? ' | GZIP= gzip -c' : ''
  const extractProbe = `${EMPTY_TAR_RAW_EMIT}${compressStage} | TAR_OPTIONS= GZIP= tar ${extractFlag} - -C ${escapedDir} >/dev/null 2>&1`
  // Space after `$(` prevents POSIX shells (e.g. dash) from parsing `$((` as arithmetic expansion.
  const paxProbe = `[ "$( ${PAX_PROBE_RAW_EMIT}${compressStage} | TAR_OPTIONS= GZIP= tar ${listFlag} - 2>/dev/null)" = ${quotePosixShell(PAX_PROBE_NAME)} ]`
  return [
    // Apply umask 077 and create target dir first so real mkdir errors (EACCES/ENOSPC) are not misclassified as missing tar.
    `(umask 077 && mkdir -p ${escapedDir} || exit 1;`,
    `if ! { ${toolCheck} && ${extractProbe} && ${paxProbe}; }; then echo ${TAR_EXEC_UNAVAILABLE}; exit ${TAR_EXEC_UNAVAILABLE_EXIT}; fi;`,
    // Clear TAR_OPTIONS/GZIP before extracting the streamed archive from stdin.
    `TAR_OPTIONS= GZIP= tar ${extractFlag} - -C ${escapedDir} && chmod 700 ${escapedDir} && chmod -R go-rwx,u+w ${escapedDir} && echo ${TAR_EXEC_DONE})`
  ].join(' ')
}

// Scope missing remote tar cache to the actual connection instance and connect generation.
const tarExecUnavailableGeneration = new WeakMap<object, number>()

/** Try streaming a POSIX directory via tar over ssh2 exec; returns false when the caller should fall back to SFTP. */
export async function tryUploadDirectoryViaSsh2Tar(
  host: Ssh2TarExecHost & { connectionKey?: object; getConnectGeneration?: () => number },
  localDir: string,
  remoteDir: string,
  hostPlatform: RemoteHostPlatform,
  signal?: AbortSignal
): Promise<boolean> {
  if (host.usesSystemSshTransport() || isWindowsRemoteHost(hostPlatform)) {
    return false
  }
  const generation = host.getConnectGeneration?.() ?? 0
  if (host.connectionKey && tarExecUnavailableGeneration.get(host.connectionKey) === generation) {
    return false
  }
  const compress = await shouldCompressLocalTarTree(localDir, signal)
  const uploadUnlessUnavailable = async (
    compressed: boolean
  ): Promise<TarExecUnavailableError | null> => {
    try {
      await uploadDirectoryViaSsh2Tar(host, localDir, remoteDir, hostPlatform, {
        signal,
        compress: compressed
      })
      return null
    } catch (error) {
      if (!(error instanceof TarExecUnavailableError)) {
        throw error
      }
      return error
    }
  }
  let unavailable = await uploadUnlessUnavailable(compress)
  if (unavailable && compress) {
    // Retry uncompressed tar once if gzip was the missing remote tool before falling back to SFTP.
    unavailable = await uploadUnlessUnavailable(false)
  }
  if (unavailable?.scope === 'remote' && host.connectionKey) {
    tarExecUnavailableGeneration.set(host.connectionKey, generation)
  }
  return !unavailable
}

async function uploadDirectoryViaSsh2Tar(
  host: Ssh2TarExecHost,
  localDir: string,
  remoteDir: string,
  hostPlatform: RemoteHostPlatform,
  options?: { signal?: AbortSignal; compress?: boolean }
): Promise<void> {
  if (isWindowsRemoteHost(hostPlatform)) {
    throw new TarExecUnavailableError('Tar exec upload is POSIX-only', { scope: 'remote' })
  }
  options?.signal?.throwIfAborted()
  const compress = options?.compress ?? true
  const localTar = createLocalTarStream(localDir, compress, options?.signal)
  const remoteCommand = makeRemoteTarExtractCommand(remoteDir, compress)
  const execAbort = new AbortController()
  const onCallerAbort = (): void => execAbort.abort(options?.signal?.reason)
  options?.signal?.addEventListener('abort', onCallerAbort, { once: true })
  // Abort execCommand immediately if local validation/read fails while the SSH channel is still opening.
  void localTar.done.catch((error) => {
    if (!execAbort.signal.aborted) {
      execAbort.abort(error)
    }
  })

  let remoteOutput: string | undefined
  let remoteError: unknown
  let remoteConfirmed = false
  let localError: unknown
  try {
    remoteOutput = await execCommand(host, remoteCommand, {
      signal: execAbort.signal,
      stdin: localTar.stdout,
      timeoutMs: REMOTE_INSTALL_TIMEOUT_MS
    })
  } catch (error) {
    remoteError = error
  } finally {
    options?.signal?.removeEventListener('abort', onCallerAbort)
  }
  remoteConfirmed =
    remoteError === undefined &&
    remoteOutput?.trim().split(/\r?\n/u).at(-1)?.trim() === TAR_EXEC_DONE
  if (!remoteConfirmed || options?.signal?.aborted) {
    localTar.stop()
  }
  try {
    await localTar.done
  } catch (error) {
    localError = error
  }

  if (remoteError !== undefined) {
    throw tarUploadFailure(remoteError, localTar.localFailure(), options?.signal?.aborted)
  }

  if (options?.signal?.aborted) {
    throw createSshOperationAbortError()
  }

  if (!remoteConfirmed) {
    throw new Error(`The host did not confirm the tar upload of ${remoteDir}`)
  }

  if (localError !== undefined) {
    throw localError
  }
}

/** The error to report when the remote command failed, which a local failure or the caller may have caused. */
function tarUploadFailure(
  remoteError: unknown,
  localError: Error | null,
  abortedByCaller: boolean | undefined
): unknown {
  // The remote side may still be running, whatever else went wrong.
  if (isUnconfirmedSshCommandTermination(remoteError)) {
    return remoteError
  }
  if (isRemoteTarUnavailableError(remoteError)) {
    return new TarExecUnavailableError('Remote host lacks tar or gzip', {
      cause: remoteError,
      scope: 'remote'
    })
  }
  if (abortedByCaller) {
    return createSshOperationAbortError()
  }
  // Preserve genuine local validation errors (e.g. path escape, file changed) that occurred before remote abort.
  return localError ?? remoteError
}

function isRemoteTarUnavailableError(error: unknown): boolean {
  if (!isSshCommandExitError(error)) {
    return false
  }
  return (
    error.exitCode === TAR_EXEC_UNAVAILABLE_EXIT &&
    error.stdout.trim().split(/\r?\n/u).at(-1)?.trim() === TAR_EXEC_UNAVAILABLE
  )
}
