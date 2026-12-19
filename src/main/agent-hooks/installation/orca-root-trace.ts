import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from '../../../shared/agent-hook-listener/configuration/orca-root-trace-read'

let traceAtEntry: OrcaRootTrace = 'unknown'

export { knownOrcaAccountRoots, readOrcaRootTrace, savedOrcaProfileMarkers, type OrcaRootTrace }

/** Must run before this process writes into those folders; a later read would see its own files. */
export function captureOrcaRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[],
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (active) {
    traceAtEntry = readOrcaRootTrace(roots, savedProfileMarkers)
  }
}

/** Entry roots and saved-profile markers for desktop startup, including the pre-override default userData folder. */
export function desktopOrcaEntryTraceInput(
  desktopApp: { getPath(name: 'appData'): string; getName(): string },
  userDataPath: string,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): [roots: string[], savedProfileMarkers: string[]] {
  const appDataPath = desktopApp.getPath('appData')
  const trimmedName = desktopApp.getName().trim()
  return [
    [
      userDataPath,
      ...(trimmedName ? [join(appDataPath, trimmedName)] : []),
      ...knownOrcaAccountRoots(home, env, [appDataPath])
    ],
    savedOrcaProfileMarkers(userDataPath)
  ]
}

export function orcaRootTraceAtEntry(): OrcaRootTrace {
  return traceAtEntry
}
