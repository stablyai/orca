import { statSync } from 'node:fs'
import path from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { ApiKeyStreamScrubber } from '../../shared/api-keys/api-key-scrub'
import { CLI_VAULT_MAX_OUTPUT_BYTES } from '../../shared/cli-vault/cli-vault-types'
import { buildSanitizedChildEnv } from './cli-vault-enroll-helpers'

const TIMEOUT_SIGKILL_GRACE_MS = 3_000
const TIMEOUT_FINAL_FALLBACK_MS = 5_000
const ALLOWED_WINDOWS_SHIM_EXTS = new Set(['.com', '.exe', '.cmd', '.bat'])

/** Resolves bare Windows CLI names on PATH including `.cmd`/`.bat` shims before spawnProcess. */
export function resolveWindowsCliBinary(
  binary: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== 'win32' || /[\\/:]/.test(binary) || /\.[a-z0-9]+$/i.test(binary)) {
    return binary
  }
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path')
  const rawPath = pathKey ? env[pathKey] : undefined
  if (!rawPath) {
    return binary
  }
  const pathextKey = Object.keys(env).find((k) => k.toLowerCase() === 'pathext')
  const rawPathext = pathextKey ? env[pathextKey] : undefined
  const parsedExts = rawPathext
    ? rawPathext
        .split(';')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => ALLOWED_WINDOWS_SHIM_EXTS.has(e))
    : []
  const exts = parsedExts.length > 0 ? parsedExts : ['.com', '.exe', '.cmd', '.bat']

  for (const rawDir of rawPath.split(';')) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1')
    // Skip empty and relative PATH entries (e.g. '.') so cwd is never searched.
    if (!dir || !path.win32.isAbsolute(dir)) {
      continue
    }
    for (const ext of exts) {
      const candidate = path.win32.join(dir, `${binary}${ext}`)
      try {
        if (statSync(candidate).isFile()) {
          return candidate
        }
      } catch {
        // Keep probing remaining PATH entries.
      }
    }
  }
  return binary
}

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

    const childEnv = buildSanitizedChildEnv(env, options?.stripEnvKeys)
    const program = resolveWindowsCliBinary(binary, childEnv)
    let timedOut = false
    let killEscalationTimer: NodeJS.Timeout | null = null
    let finalWaitTimer: NodeJS.Timeout | null = null

    const child = spawnProcess({
      program,
      args: [...args],
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const finish = (outcome: IsolatedExecResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer)
      }
      if (finalWaitTimer) {
        clearTimeout(finalWaitTimer)
      }
      resolve(outcome)
    }

    const timeoutOutcome = (): IsolatedExecResult => ({
      ok: false,
      status: 'timeout',
      detail: `CLI command timed out after ${Math.round(timeoutMs / 1000)}s.`
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        finish(timeoutOutcome())
        return
      }
      killEscalationTimer = setTimeout(() => {
        if (settled) {
          return
        }
        try {
          child.kill('SIGKILL')
        } catch {
          // Process already exited.
        }
      }, TIMEOUT_SIGKILL_GRACE_MS)
      finalWaitTimer = setTimeout(() => {
        finish(timeoutOutcome())
      }, TIMEOUT_FINAL_FALLBACK_MS)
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
      if (timedOut) {
        finish(timeoutOutcome())
        return
      }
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
