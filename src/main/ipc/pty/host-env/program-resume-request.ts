import { PROGRAM_RESUME_REQUEST_ENV } from '../../../../shared/program-resume/command'

/** Asks for OSC 7577 reports in a terminal without status hooks, which otherwise name its conversation. */
export function requestProgramResume(
  env: Record<string, string>,
  launch: {
    hooks: { enabled: boolean; awaitingHookDecision: boolean }
    isWsl: boolean
    launchAgent: string | undefined
  }
): void {
  const { hooks, isWsl, launchAgent } = launch
  // Codex never reports from Orca's shells, and a token makes it hide its process details.
  if (!hooks.enabled && !hooks.awaitingHookDecision && !isWsl && launchAgent !== 'codex') {
    env[PROGRAM_RESUME_REQUEST_ENV] = '1'
  }
}
