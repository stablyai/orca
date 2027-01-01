import {
  WSL_HOST_WSL_ERROR_VALUES,
  type WslHostWslError
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'

/** wsl.exe's own launch-failure exit, distinct from any status the guest process can return. */
const WSL_HOST_FAILURE_EXIT_CODE = 0xffffffff

/** Node reports the unsigned DWORD; >>> 0 also folds a signed -1. */
export function isWslHostFailureExitCode(code: number | null | undefined): boolean {
  return typeof code === 'number' && code >>> 0 === WSL_HOST_FAILURE_EXIT_CODE
}

/** wsl.exe writes its own errors to stdout; strip UTF-16LE NULs left when WSL_UTF8 was ignored. */
export function readWslHostDiagnostic(stdout: string): string {
  return stdout.replaceAll('\u0000', '').trim()
}

// WSL prints the number of a code its version has no name for.
const WSL_ERROR_BY_NUMBER = new Map<string, WslHostWslError>([
  ['0x8007000e', 'e_outofmemory'],
  ['0x800705aa', 'error_no_system_resources'],
  ['0x800705af', 'error_commitment_limit'],
  ['0x80370107', 'hcs_e_terminated'],
  ['0x800706ba', 'rpc_s_server_unavailable'],
  ['0x800706be', 'rpc_s_call_failed'],
  ['0x80010108', 'rpc_e_disconnected'],
  ['0x80072747', 'wsaenobufs'],
  ['0x80072749', 'wsaenotconn'],
  ['0x8007274c', 'wsaetimedout'],
  ['0x8007274d', 'wsaeconnrefused']
])

/** The code after `Wsl/Service/...`: WSL translates the words around it, never the code. */
export function readWslErrorCode(stdout: string, stderr = ''): WslHostWslError {
  const code = lastWslCode(stdout) ?? lastWslCode(stderr)
  if (!code) {
    return 'none'
  }
  return (
    WSL_ERROR_BY_NUMBER.get(code) ??
    WSL_HOST_WSL_ERROR_VALUES.find((value) => value === code) ??
    'other'
  )
}

function lastWslCode(output: string): string | undefined {
  return [...readWslHostDiagnostic(output).matchAll(/\bWsl(?:\/\w+)*\/(\w+)/g)]
    .at(-1)?.[1]
    .toLowerCase()
}

/** Why a guest command failed: its stderr, else wsl.exe's own error, else the exit status. */
export function describeWslProcessFailure(result: {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}): string {
  const stderr = result.stderr.trim()
  if (stderr) {
    return stderr
  }
  if (result.timedOut) {
    return 'timed out'
  }
  if (isWslHostFailureExitCode(result.code)) {
    const diagnostic = readWslHostDiagnostic(result.stdout)
    return diagnostic ? `wsl.exe: ${diagnostic}` : 'wsl.exe could not start the command.'
  }
  return `exited with code ${result.code ?? 'unknown'}`
}
