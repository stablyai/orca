import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from '#shared/agent-hook-listener/configuration/orca-root-trace-read'

let traceAtEntry: OrcaRootTrace = 'unknown'

export type { OrcaRootTrace }

export function captureOrcaRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[]
): void {
  traceAtEntry = readOrcaRootTrace(roots, savedProfileMarkers)
}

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

export function adoptOrcaRootTraceAtEntry(trace: OrcaRootTrace): void {
  traceAtEntry = trace
}

export const orcaRootTraceAtEntry = (): OrcaRootTrace => traceAtEntry
