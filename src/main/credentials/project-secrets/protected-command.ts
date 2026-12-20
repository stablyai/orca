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

export async function runApprovedCommand(
  command: ProtectedCommand,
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
  try {
    const result = await runProcess({
      program: argv[0]!,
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
