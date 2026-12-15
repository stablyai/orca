import type { OrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'

// Only Electron preflight can nominate its acquired lock. Other hosts still run the proof.
let desktop: OrcadInstanceLock | undefined

export function setJournalRetirementDesktop(
  lock: OrcadInstanceLock,
  packaged: boolean,
  serveMode: boolean
): void {
  desktop = packaged && !serveMode && lock.record.role === 'desktop' ? lock : undefined
}

export function journalRetirementDesktop(): OrcadInstanceLock | undefined {
  return desktop
}
