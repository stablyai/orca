import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { access, open, stat } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import type {
  ProtectedCommand,
  ProtectedCommandResult
} from '../../../shared/rpc-contract/projects/protected-command-params'
import { isAllowedProjectSecretEnvName } from './project-runtime-secret-env'
import { readProtonPassField } from './proton-pass-secret-provider'

export function validateProtectedCommand({ argv, cwd, variable }: ProtectedCommand): void {
  const program = argv[0]!
  if (
    !path.isAbsolute(program) ||
    !path.isAbsolute(cwd) ||
    (process.platform === 'win32' &&
      (!/^[a-z]:[\\/].*\.exe$/i.test(program) || !/^[a-z]:[\\/]/i.test(cwd)))
  ) {
    throw new Error('Specify an absolute executable and working directory on this host.')
  }
  if (
    !isAllowedProjectSecretEnvName(variable) ||
    /^(SYSTEMROOT|COMSPEC|WINDIR|PATHEXT|PROTON_PASS_.*)$/.test(variable)
  ) {
    throw new Error('Choose a non-reserved environment variable.')
  }
}

function fileIdentity(file: BigIntStats): string {
  return [file.dev, file.ino, file.mode, file.size, file.mtimeNs, file.ctimeNs].join(':')
}

export async function executableIdentity(
  program: string,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    const deadline = AbortSignal.timeout(10_000)
    await access(program, constants.X_OK)
    const before = await stat(program, { bigint: true })
    if (!before.isFile() || before.size === 0n) {
      return null
    }
    const stamp = fileIdentity(before)
    const file = await open(program, constants.O_RDONLY | constants.O_NONBLOCK)
    const hash = createHash('sha256')
    try {
      if (fileIdentity(await file.stat({ bigint: true })) !== stamp) {
        return null
      }
      const stream = file.createReadStream({
        autoClose: false,
        end: Number(before.size) - 1,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline
      })
      for await (const chunk of stream) {
        hash.update(chunk)
      }
      if (BigInt(stream.bytesRead) !== before.size) {
        return null
      }
    } finally {
      await file.close()
    }
    if (fileIdentity(await stat(program, { bigint: true })) === stamp) {
      return `${stamp}:${hash.digest('hex')}`
    }
  } catch {
    // Filesystem diagnostics can contain host paths.
  }
  return null
}

export async function runApprovedCommand(
  command: ProtectedCommand,
  reviewedIdentity: string,
  temporary: string | undefined,
  signal: AbortSignal | undefined,
  stillAllowed: () => boolean
): Promise<ProtectedCommandResult> {
  const { source, argv, cwd, variable } = command
  const field =
    source === 'temporary' ? { value: temporary } : await readProtonPassField(source, signal)
  if ('error' in field) {
    throw new Error(field.error)
  }
  const value = field.value
  if (!value || signal?.aborted || !stillAllowed()) {
    throw new Error('The protected command was cancelled or the field is unavailable.')
  }
  if ((await executableIdentity(argv[0]!, signal)) !== reviewedIdentity) {
    throw new Error('The executable changed or could not be verified. Request a new review.')
  }
  if (signal?.aborted || !stillAllowed()) {
    throw new Error('The protected command was cancelled.')
  }
  try {
    const result = await runProcess({
      program: argv[0]!,
      // Avoid queuing the launch on a worker after checking the executable.
      launch: () => null,
      args: argv.slice(1),
      cwd,
      env: {
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        [variable]: value
      },
      signal,
      timeoutMs: 30_000,
      maxOutputBytes: 64 * 1024,
      killOnOutputLimit: true,
      terminationBarrier: true
    })
    // A clipped value cannot be reliably redacted.
    if (result.code !== null && !result.timedOut && !result.outputTruncated && !signal?.aborted) {
      return {
        code: result.code,
        stdout: result.stdout.replaceAll(value, '[redacted]'),
        stderr: result.stderr.replaceAll(value, '[redacted]')
      }
    }
  } catch {
    // Spawn diagnostics can include the environment or child output.
  }
  throw new Error('The protected command could not finish. Output withheld.')
}
