import { z } from 'zod'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationCoordinatorKey } from '../addressing/orchestration-caller-identity'
import { readCrewParentInputs } from './crew-parent-inputs'
import {
  readCrewApprovals,
  readCrewOwnedRunAddresses,
  readCrewQuestions,
  readCrewRuns,
  readCrewTraffic,
  type CrewAssignmentRow
} from './crew-query'
import { CrewSourceClaims } from './crew-source-claims'
import { CrewSourceMail } from './crew-source-mail'
import { CrewSourceRuns } from './crew-source-runs'

/** Disposable host input indexes contain source facts, never projected parties or selected parents. */
export function createCrewSourceInputs(db: OrchestrationDb | null, capacity = () => 256) {
  const sourceFingerprint =
    z
      .object({ caller_fingerprint: z.string() })
      .optional()
      .parse(
        db?.db
          .prepare(
            "SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport = 'local_authenticated_transport'"
          )
          .get()
      )?.caller_fingerprint ?? null
  const claims = new CrewSourceClaims(sourceFingerprint, (addresses, panes) =>
    db ? readCrewParentInputs(db, addresses, panes) : null
  )
  const runs = new CrewSourceRuns(
    {
      runs: (addresses) => (db ? readCrewRuns(db, addresses) : []),
      owned: (party, legacyOwner) => (db ? readCrewOwnedRunAddresses(db, party, legacyOwner) : []),
      legacyOwner: () => db?.runs.getLegacyAdoptedRunMailboxOwner() ?? null
    },
    capacity
  )
  const mail = new CrewSourceMail(
    {
      traffic: (aliases, since) =>
        db ? readCrewTraffic(db, aliases, new Date(since).toISOString()) : [],
      questions: (aliases) => (db ? readCrewQuestions(db, aliases) : []),
      approvals: (aliases) => (db ? readCrewApprovals(db, aliases) : [])
    },
    capacity
  )
  return {
    parentInputs: (addresses: string[], panes?: string[]) => claims.parentInputs(addresses, panes),
    replaceAssignments: (rows: Iterable<CrewAssignmentRow>) => claims.replaceAssignments(rows),
    provenance: (addresses: string[], panes?: string[]) => claims.provenance(addresses, panes),
    activeRemoteAttachmentForPane: (pane: string) => claims.activeRemoteAttachmentForPane(pane),
    runInputs: (addresses: string[]) => runs.runInputs(addresses),
    legacyOwner: () => runs.legacyOwner(),
    ownedRuns: (party: OrchestrationCoordinatorKey) => runs.ownedRuns(party),
    traffic: (aliases: string[], now: number) => mail.traffic(aliases, now),
    questions: (aliases: string[]) => mail.questions(aliases),
    approvals: (aliases: string[]) => mail.approvals(aliases),
    invalidateTraffic: (addresses?: ReadonlySet<string>) => mail.invalidateTraffic(addresses)
  }
}
