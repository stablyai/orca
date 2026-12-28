import { ORCAD_WSL_HOST_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

/** Startup phase timing: on in a WSL host, whose slow starts are hard to see from Windows (#87168), and in the real-distro lane. */
export const ORCAD_STARTUP_TIMING_ENV = 'ORCA_E2E_ORCAD_STARTUP_TIMING'

export const ORCAD_STARTUP_TIMING_PREFIX = '[orcad] startup timing '

/** Each phase's start and end, in ms since this process started. */
type OrcadStartupPhase = [name: string, startMs: number, endMs: number]

export function createOrcadStartupTiming(
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = () => performance.now(),
  write: (line: string) => void = (line) => console.error(line),
  onPhaseStart?: (name: string) => void
) {
  const enabled = env[ORCAD_STARTUP_TIMING_ENV] === '1' || env[ORCAD_WSL_HOST_ENV] === '1'
  const phases: OrcadStartupPhase[] = []
  return {
    async time<T>(name: string, run: () => Promise<T>): Promise<T> {
      onPhaseStart?.(name)
      if (!enabled) {
        return run()
      }
      const startMs = now()
      try {
        return await run()
      } finally {
        phases.push([name, Math.round(startMs), Math.round(now())])
      }
    },
    /** One stderr line, so it lands in the slot log and never in the readiness stdout. */
    report(): void {
      if (enabled) {
        write(
          `${ORCAD_STARTUP_TIMING_PREFIX}${JSON.stringify({ readyMs: Math.round(now()), phases })}`
        )
      }
    }
  }
}

export function createOrcadStartupTimingForHost(onPhaseStart?: (name: string) => void) {
  return createOrcadStartupTiming(undefined, undefined, undefined, onPhaseStart)
}
