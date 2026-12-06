import { RuntimeClientError } from './types'

function describeAccessTarget(
  metadataPath?: string,
  endpoint?: string
): readonly [blocked: string, operation: 'read' | 'connection'] {
  if (metadataPath) {
    return [`reading Orca runtime metadata at ${metadataPath}`, 'read']
  }
  if (endpoint) {
    return [`connecting to Orca at ${endpoint}`, 'connection']
  }
  return ['connecting to Orca', 'connection']
}

// Errno determines denial; CODEX_SANDBOX only selects wording.
export function runtimeAccessDeniedError(
  error: Error,
  target?: string | { metadataPath?: string; endpoint?: string }
): RuntimeClientError | null {
  const systemCode = 'code' in error ? error.code : undefined
  if (systemCode !== 'EPERM' && systemCode !== 'EACCES') {
    return null
  }
  const metadataPath = typeof target === 'string' ? target : target?.metadataPath
  const endpoint = typeof target === 'string' ? undefined : target?.endpoint
  const codexSandbox = Boolean(process.env.CODEX_SANDBOX)
  const [blocked, operation] = describeAccessTarget(metadataPath, endpoint)
  const message = codexSandbox
    ? `The Codex sandbox blocked this command from ${blocked} (${systemCode}). Orca may be running normally.`
    : `Permission denied ${blocked} (${systemCode}). Orca may be running normally; this command's sandbox or OS permissions block the ${operation}.`
  const retryStep = codexSandbox
    ? "Retry through Codex's existing escalation when the session permits it; otherwise run the same command from a terminal outside the sandbox."
    : 'Re-run this command outside its sandbox, or as a user allowed to reach the Orca runtime.'
  return new RuntimeClientError('runtime_access_denied', message, {
    systemCode,
    nextSteps: [
      retryStep,
      "Do not restart Orca or run 'orca open'; a restart cannot grant this command access."
    ]
  })
}
