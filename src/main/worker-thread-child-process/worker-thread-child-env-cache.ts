import {
  nonInteractiveGitEnv,
  untranslatedGitOutputEnv
} from '../git/command-runner/git-environment/git-process-env'
import type {
  WorkerChildEnvPreset,
  WorkerThreadChildErrorPayload
} from './worker-thread-child-process-protocol'

export function toWorkerChildErrorPayload(error: unknown): WorkerThreadChildErrorPayload {
  if (!(error instanceof Error)) {
    return { message: String(error) }
  }
  const { code, errno, syscall, path }: NodeJS.ErrnoException = error
  return {
    message: error.message,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof errno === 'number' ? { errno } : {}),
    ...(typeof syscall === 'string' ? { syscall } : {}),
    ...(typeof path === 'string' ? { path } : {})
  }
}

function buildEnvPreset(
  preset: WorkerChildEnvPreset,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  switch (preset) {
    case 'non-interactive-git':
      return nonInteractiveGitEnv(baseEnv)
    case 'untranslated-git':
      return untranslatedGitOutputEnv(baseEnv)
    case 'non-interactive-gh':
      return {
        ...baseEnv,
        GH_PROMPT_DISABLED: baseEnv.GH_PROMPT_DISABLED ?? '1',
        GH_TELEMETRY: baseEnv.GH_TELEMETRY ?? 'false'
      }
  }
}

/** Caches default child env presets on the worker and rebuilds them when main syncs env. */
export class WorkerChildEnvCache {
  private baseEnv: NodeJS.ProcessEnv = { ...process.env }
  private presets: Partial<Record<WorkerChildEnvPreset, NodeJS.ProcessEnv>> = {}

  sync(env: Record<string, string | undefined>): void {
    this.baseEnv = env
    this.presets = {}
  }

  resolve(spec: {
    env?: Record<string, string | undefined>
    envPreset?: WorkerChildEnvPreset
  }): Record<string, string | undefined> {
    if (spec.env !== undefined) {
      return spec.env
    }
    if (spec.envPreset) {
      return (this.presets[spec.envPreset] ??= buildEnvPreset(spec.envPreset, this.baseEnv))
    }
    return this.baseEnv
  }
}
