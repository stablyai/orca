import { ownDispatchCapability } from '#shared/orchestration/dispatch-capability'
import { RuntimeClientError } from './types'

const REPORTS = ['send', 'ask', 'check', 'reply', 'task-update']
const AS_WORKER_STEP = `Before asking for escalated permissions: \`orca orchestration as-worker <${REPORTS.join(' | ')}>\` reports to your coordinator and nobody else, with only your own worker credential, so a sandbox can let that one command out. Run it alone, each text in single quotes, with ’ for an apostrophe and no backtick or $: those can keep it in. If it is blocked or refused too, go on with the next step; \`orca skills get orchestration --reference sandboxed-workers\` has the setting that lets it out.`

function asWorkerCanHelp(argv: readonly string[]): boolean {
  const [group, verb] = argv.filter((word) => !word.startsWith('-'))
  return (
    group === 'orchestration' &&
    // Blocked itself, it may only have been written in a way its sandbox keeps in.
    (verb === 'as-worker' || REPORTS.includes(verb)) &&
    ownDispatchCapability(process.env) !== undefined &&
    // Windows has no setting that lets as-worker out.
    process.platform !== 'win32'
  )
}

// Errno determines denial; CODEX_SANDBOX only selects wording.
export function runtimeAccessDeniedError(
  error: Error,
  metadataPath?: string
): RuntimeClientError | null {
  const systemCode = 'code' in error ? error.code : undefined
  if (systemCode !== 'EPERM' && systemCode !== 'EACCES') {
    return null
  }
  const codexSandbox = Boolean(process.env.CODEX_SANDBOX)
  const [blocked, target] = metadataPath
    ? [`reading Orca runtime metadata at ${metadataPath}`, 'read']
    : ['connecting to Orca', 'connection']
  const message = codexSandbox
    ? `The Codex sandbox blocked this command from ${blocked} (${systemCode}). Orca may be running normally.`
    : `Permission denied ${blocked} (${systemCode}). Orca may be running normally; this command's sandbox or OS permissions block the ${target}.`
  const retryStep = codexSandbox
    ? "Retry through Codex's existing escalation when the session permits it; otherwise run the same command from a terminal outside the sandbox."
    : 'Re-run this command outside its sandbox, or as a user allowed to reach the Orca runtime.'
  return new RuntimeClientError('runtime_access_denied', message, {
    systemCode,
    nextSteps: [
      ...(asWorkerCanHelp(process.argv.slice(2)) ? [AS_WORKER_STEP] : []),
      retryStep,
      "Do not restart Orca or run 'orca open'; a restart cannot grant this command access."
    ]
  })
}
