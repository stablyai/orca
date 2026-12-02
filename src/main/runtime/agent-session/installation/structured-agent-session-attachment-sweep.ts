import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { AgentSessionAttachmentSweepFacts } from '../../../native-chat/agent-session-attachments/agent-session-attachment-sweep'
import type { JournalUploadCustody } from '../../../native-chat/agent-session-journal/database/journal-legacy-custody'
import type { JournalWriterEffect } from '../../../native-chat/agent-session-journal/journal-writer-effects'

/** Filesystem awaits release the writer; each claim decision returns to its sole transaction owner. */
export function structuredAgentSessionAttachmentSweepFacts(
  database: JournalSqlDatabase,
  retainedUploadIds?: () => Promise<ReadonlySet<string> | null>
): AgentSessionAttachmentSweepFacts {
  const writable = () => !database.readOnly && !database.isClosed
  type SweepOperation = Extract<JournalWriterEffect, { kind: 'sweep' }>['operation']
  const sweep = async (operation: SweepOperation) =>
    writable() ? (await database.effects([{ kind: 'sweep', operation }]))[0] : undefined
  const custody = async (
    operation: Extract<SweepOperation, { kind: 'candidate' | 'resume' }>
  ): Promise<JournalUploadCustody> => {
    const result = await sweep(operation).catch(() => undefined)
    return result === 'protected' || result === 'unclaimed' ? result : 'unknown'
  }
  return {
    ...(retainedUploadIds ? { retention: { uploads: retainedUploadIds } } : {}),
    legacyCustodyKnown: async () =>
      (await sweep({ kind: 'legacy-custody-gate' }).catch(() => undefined)) === true,
    endLegacyCustody: async (unknown) => {
      await sweep({ kind: 'legacy-custody-end', unknown }).catch(() => undefined)
    },
    candidate: (uploadId, now, mark) => custody({ kind: 'candidate', uploadId, now, mark }),
    resume: (uploadId) => custody({ kind: 'resume', uploadId }),
    listBeingSwept: async (stopped = () => false) => {
      const uploads: string[] = []
      let after: string | null = null
      while (!stopped() && writable()) {
        const page = await database.readers.database({ kind: 'attachment-sweeps', after })
        if (page.kind !== 'attachment-sweeps') {
          throw new Error('journal reader returned no attachment sweeps')
        }
        uploads.push(...page.uploadIds)
        if (page.uploadIds.length < 128) {
          break
        }
        after = page.uploadIds.at(-1)!
      }
      return uploads
    },
    finishSweep: async (uploadId) => {
      await sweep({ kind: 'finish', uploadId })
    },
    pruneClaims: async (stopped, admitCustody) => {
      let after = 0
      while (!stopped() && writable()) {
        const page = await database.readers.database({ kind: 'attachment-claims', after })
        if (stopped()) {
          return true
        }
        if (page.kind !== 'attachment-claims') {
          throw new Error('journal reader returned no attachment claims')
        }
        if (page.claims.length === 0) {
          break
        }
        if (admitCustody && !(await admitCustody())) {
          return false
        }
        if (stopped()) {
          return true
        }
        const result = await sweep({ kind: 'prune', pairs: page.claims }).catch(() => undefined)
        if (typeof result !== 'number') {
          return false
        }
        after = page.claims.at(-1)!.rowid
        if (page.claims.length < 128) {
          break
        }
      }
      return stopped() || writable()
    }
  }
}
