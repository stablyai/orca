// Treat --connect exit 42 as terminal version refusal: skip transport backoff and ask for manual reconnect.

class RelayVersionMismatchError extends Error {
  readonly name = 'RelayVersionMismatchError'

  constructor(
    readonly expected: string | undefined,
    readonly got: string | undefined,
    readonly stderr?: string
  ) {
    super(
      `Remote relay version mismatch — expected=${expected ?? 'unknown'}, ` +
        `daemon=${got ?? 'unknown'}. The remote daemon was launched against a different ` +
        `relay binary than the local client expects. Please reconnect manually.`
    )
  }
}

// relay-handshake.ts maps wire version refusal to exit 42.
const RELAY_EXIT_CODE_VERSION_MISMATCH = 42

// relay-handshake.ts maps credential refusal to exit 43; older bridges exit 1, so only 43 proves refusal.
const RELAY_EXIT_CODE_CREDENTIAL_MISMATCH = 43

/** A credential refusal proves a live endpoint on every host, without lsof. */
class RelayCredentialMismatchError extends Error {
  readonly name = 'RelayCredentialMismatchError'

  constructor(readonly stderr?: string) {
    super(
      'The remote relay refused this connection: the endpoint credential on disk does not match ' +
        'the one the running relay holds. Orca will not replace that relay while it holds terminals.'
    )
  }
}

export function buildRelayHandshakeRefusalError(
  exitCode: number | null,
  stderr: string
): RelayVersionMismatchError | RelayCredentialMismatchError | null {
  if (exitCode === RELAY_EXIT_CODE_CREDENTIAL_MISMATCH) {
    return new RelayCredentialMismatchError(stderr.trim())
  }
  if (exitCode !== RELAY_EXIT_CODE_VERSION_MISMATCH) {
    return null
  }
  const { expected, got } = parseHandshakeMismatchStderr(stderr)
  return new RelayVersionMismatchError(expected, got, stderr.trim())
}

// Preserve both versions from --connect's handshake diagnostic.
function parseHandshakeMismatchStderr(stderr: string): {
  expected: string | undefined
  got: string | undefined
} {
  const match = /expected=([^,\s]+),\s*daemon=([^\s;]+)/.exec(stderr)
  if (!match) {
    return { expected: undefined, got: undefined }
  }
  return { expected: match[1], got: match[2] }
}
