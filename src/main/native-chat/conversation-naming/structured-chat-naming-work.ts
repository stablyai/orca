import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredChatNameContext } from './structured-chat-naming-types'

export type NamingRequest = {
  record: AgentSessionRecord
  automatic: boolean
  /** True when refreshing an existing automatic title from multi-message context. */
  refinement?: boolean
  checkpoint?: number
  firstPrompt?: string
  nameContext?: StructuredChatNameContext
}
type NamingJob = {
  desired?: NamingRequest
  executing?: NamingRequest
  refineAfter?: boolean
  preparing: boolean
  settling?: AgentSessionRecord
  lastRecord: AgentSessionRecord
}

const contextId = (record: Pick<AgentSessionRecord, 'providerContextBoundary'>) =>
  record.providerContextBoundary?.operationId ?? null

export function createStructuredChatNamingWork(deps: {
  retryRefinement: (record: AgentSessionRecord) => void
  applicable: (request: NamingRequest) => boolean
  prepare: (
    request: NamingRequest,
    desiredRequest: () => NamingRequest | undefined
  ) => Promise<NamingRequest | null>
  execute: (request: NamingRequest, firstPrompt: string) => Promise<void>
  settled?: (record: AgentSessionRecord) => Promise<AgentSessionRecord | null> | null
  changed: (record: AgentSessionRecord) => void
  warn: (sessionId: string, error: unknown) => void
}) {
  const jobs = new Map<string, NamingJob>()
  const startPrepare = (sessionId: string, job: NamingJob) => {
    job.preparing = true
    void (async () => {
      while (job.desired && job.desired.firstPrompt === undefined) {
        const request = job.desired
        job.lastRecord = request.record
        try {
          const prepared = await deps.prepare(request, () => job.desired)
          if (prepared) {
            job.lastRecord = prepared.record
          }
          if (job.desired === request) {
            job.desired = prepared ?? undefined
          } else if (prepared && job.desired) {
            job.desired = prepared
          }
        } catch (error) {
          if (job.desired === request) {
            job.desired = undefined
          }
          deps.warn(sessionId, error)
        }
      }
    })().finally(() => {
      job.preparing = false
      drain(sessionId, job, true)
      if (!jobs.has(sessionId)) {
        deps.changed(job.lastRecord)
      }
    })
  }
  const drain = (sessionId: string, job: NamingJob, allowSettle: boolean) => {
    const request = job.desired
    if (!job.executing && !job.settling && request?.firstPrompt !== undefined) {
      const firstPrompt = request.firstPrompt
      job.desired = undefined
      job.executing = request
      void deps
        .execute(request, firstPrompt)
        .catch((error: unknown) => deps.warn(sessionId, error))
        .finally(() => {
          job.executing = undefined
          drain(sessionId, job, true)
          deps.changed(request.record)
        })
      return
    }
    if (!job.preparing && !job.executing && !job.desired && !job.settling) {
      if (allowSettle && deps.settled) {
        const settledRecord = job.lastRecord
        let settling: Promise<AgentSessionRecord | null> | null = null
        try {
          settling = deps.settled(settledRecord)
        } catch (error) {
          deps.warn(sessionId, error)
        }
        if (settling) {
          job.settling = settledRecord
          void settling
            .then((named) => {
              if (
                named &&
                job.desired &&
                !job.desired.automatic &&
                job.desired.firstPrompt === undefined &&
                contextId(named) === contextId(job.desired.record)
              ) {
                job.desired = { ...job.desired, record: named }
              }
            })
            .catch((error: unknown) => deps.warn(sessionId, error))
            .finally(() => {
              job.settling = undefined
              if (job.desired && job.desired.firstPrompt === undefined && !job.preparing) {
                startPrepare(sessionId, job)
              } else {
                drain(sessionId, job, false)
              }
              if (!jobs.has(sessionId)) {
                deps.changed(settledRecord)
              }
            })
          return
        }
      }
      jobs.delete(sessionId)
      if (job.refineAfter) {
        deps.retryRefinement(job.lastRecord)
      }
    }
  }
  return {
    run(record: AgentSessionRecord, automatic: boolean, refinement = false) {
      const { sessionId } = record
      const job: NamingJob = jobs.get(sessionId) ?? { preparing: false, lastRecord: record }
      if (refinement && (job.desired || job.executing || job.settling)) {
        job.refineAfter = true
        return
      }
      const pending = job.desired ?? job.executing
      const explicitRequestSupersedesPendingAutomatic =
        !automatic && pending?.automatic === true && pending.firstPrompt === undefined
      if (
        pending &&
        deps.applicable(pending) &&
        contextId(pending.record) === contextId(record) &&
        !explicitRequestSupersedesPendingAutomatic
      ) {
        return
      }
      job.lastRecord = record
      job.desired = { record, automatic, refinement }
      jobs.set(sessionId, job)
      if (!job.preparing && !job.settling) {
        startPrepare(sessionId, job)
      }
      deps.changed(record)
    },
    activeSessionIds: () =>
      [...jobs]
        .filter(
          ([, job]) =>
            (job.desired && deps.applicable(job.desired)) ||
            (job.executing && deps.applicable(job.executing)) ||
            job.settling !== undefined
        )
        .map(([id]) => id),
    hasExplicitRequest: (sessionId: string) => {
      const job = jobs.get(sessionId)
      return Boolean(
        job &&
        ((job.desired && !job.desired.automatic && deps.applicable(job.desired)) ||
          (job.executing && !job.executing.automatic && deps.applicable(job.executing)))
      )
    }
  }
}
