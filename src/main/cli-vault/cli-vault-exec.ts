import { spawnProcess } from '@orca/process-host'
import { ApiKeyStreamScrubber } from '../../shared/api-keys/api-key-scrub'
import { CLI_VAULT_MAX_OUTPUT_BYTES } from '../../shared/cli-vault/cli-vault-types'
import { buildSanitizedChildEnv } from './cli-vault-enroll-helpers'

export type IsolatedExecOptions = {
  /** Secret values scrubbed chunk-by-chunk BEFORE output truncation so no prefix leaks at the cap. */
  secretValues?: readonly string[]
  /** Inherited provider auth/config env var names stripped before applying `env`. */
  stripEnvKeys?: readonly string[]
  /** Human-only live output listener (e.g., OAuth device code & URL during interactive sign-in). */
  onOutputChunk?: (stream: 'stdout' | 'stderr', chunk: Buffer) => void
}

export type IsolatedExecResult =
  | { ok: true; exitCode: number; stdout: Buffer; stderr: Buffer; truncated: boolean }
  | { ok: false; status: 'timeout' | 'failed'; detail: string }

export async function execIsolatedCli(
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd: string,
  timeoutMs: number,
  options?: IsolatedExecOptions
): Promise<IsolatedExecResult> {
  return new Promise((resolve) => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let totalBytes = 0
    let truncated = false
    let settled = false
    const secretValues = options?.secretValues ?? []
    const stdoutScrubber = secretValues.length > 0 ? new ApiKeyStreamScrubber(secretValues) : null
    const stderrScrubber = secretValues.length > 0 ? new ApiKeyStreamScrubber(secretValues) : null

    const child = spawnProcess({
      program: binary,
      args: [...args],
      cwd,
      env: buildSanitizedChildEnv(env, options?.stripEnvKeys),
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const finish = (outcome: IsolatedExecResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore kill failures on already-exited processes.
      }
      finish({
        ok: false,
        status: 'timeout',
        detail: `CLI command timed out after ${Math.round(timeoutMs / 1000)}s.`
      })
    }, timeoutMs)

    const collect = (target: Buffer[], chunk: Buffer): void => {
      if (chunk.byteLength === 0) {
        return
      }
      if (totalBytes >= CLI_VAULT_MAX_OUTPUT_BYTES) {
        truncated = true
        return
      }
      const remaining = CLI_VAULT_MAX_OUTPUT_BYTES - totalBytes
      if (chunk.byteLength > remaining) {
        target.push(chunk.subarray(0, remaining))
        totalBytes += remaining
        truncated = true
        return
      }
      target.push(chunk)
      totalBytes += chunk.byteLength
    }

    child.stdout?.on('data', (raw: Buffer) => {
      const buf = Buffer.from(raw)
      options?.onOutputChunk?.('stdout', buf)
      collect(stdoutChunks, stdoutScrubber ? stdoutScrubber.push(buf) : buf)
    })
    child.stderr?.on('data', (raw: Buffer) => {
      const buf = Buffer.from(raw)
      options?.onOutputChunk?.('stderr', buf)
      collect(stderrChunks, stderrScrubber ? stderrScrubber.push(buf) : buf)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code ?? 'error'
      finish({
        ok: false,
        status: 'failed',
        detail:
          code === 'ENOENT'
            ? `CLI binary "${binary}" is not installed on this machine.`
            : `Failed to start "${binary}" (${code}).`
      })
    })
    child.on('close', (code) => {
      if (stdoutScrubber) {
        collect(stdoutChunks, stdoutScrubber.finish())
      }
      if (stderrScrubber) {
        collect(stderrChunks, stderrScrubber.finish())
      }
      finish({
        ok: true,
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        truncated
      })
    })
  })
}
