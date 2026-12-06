import { runProcessSync } from '@orca/process-host'

export type RootRun = { code: number; stdout: string; stderr: string }

// Local commands answer in the same shape as the root entry, so callers never handle a throw.
export function runLocal(program: string, args: readonly string[], timeoutMs: number): RootRun {
  try {
    const result = runProcessSync({ program, args, timeoutMs })
    return { code: result.code ?? 1, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { code: 127, stdout: '', stderr: `${program}: ${message}` }
  }
}

// Every privileged host step goes through the reviewed root entry: the bytes come from
// origin/main of the root-scripts repo, so a session never has to know sudo lines.
export function runRootScript(script: string, apply: boolean): RootRun {
  const args = ['-n', 'hw-root-apply', script, ...(apply ? ['--apply'] : [])]
  return runLocal('sudo', args, 180_000)
}

// Root scripts answer in JSON; anything else means the channel itself refused.
export function parseRootJson(run: RootRun): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(run.stdout.trim())
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function reportRootFailure(run: RootRun, json: boolean): void {
  const message = run.stderr.trim() || run.stdout.trim() || 'root entry refused'
  if (json) {
    console.log(JSON.stringify({ ok: false, code: run.code, error: message }, null, 2))
  } else {
    console.error(message)
  }
  process.exitCode = run.code || 1
}
