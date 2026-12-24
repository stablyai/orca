import { defineOrchestrationMethod } from './access/orchestration-method-access'
import {
  PersistantWorkBindSessionParams,
  PersistantWorkBoardParams,
  PersistantWorkCreateParams,
  PersistantWorkGetParams,
  PersistantWorkListParams,
  PersistantWorkUpdateParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-persistant-work-params'
import {
  PersistantKnowledgeCreateParams,
  PersistantKnowledgeArchiveParams,
  PersistantKnowledgeListParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-persistant-knowledge-params'

export const ORCHESTRATION_PERSISTANT_WORK_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.persistant.knowledgeCreate',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantKnowledgeCreateParams,
    handler: (params, { runtime }) => ({
      knowledge: runtime.getOrchestrationDb().createPersistantKnowledge({
        ...params,
        project: params.project ?? null,
        source: params.source ?? null
      })
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.knowledgeList',
    access: { kind: 'reads', collection: true, targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantKnowledgeListParams,
    handler: (params, { runtime }) => ({
      knowledge: runtime
        .getOrchestrationDb()
        .listPersistantKnowledge(params.project, params.includeArchived)
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.knowledgeArchive',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantKnowledgeArchiveParams,
    handler: (params, { runtime }) => ({
      knowledge: runtime
        .getOrchestrationDb()
        .archivePersistantKnowledge(params.id, params.expectedRevision)
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workCreate',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkCreateParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const work = db.createPersistantWork({
        project: params.project ?? null,
        title: params.title,
        objective: params.objective ?? params.title,
        acceptance: params.acceptance ?? '',
        authority: params.authority ?? '',
        state: 'proposed',
        ownerDispatchId: null
      })
      if (params.sessionId) {
        db.bindPersistantWorkSession(work.id, params.sessionId)
      }
      return { work }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workGet',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkGetParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const work = params.workId
        ? db.getPersistantWork(params.workId)
        : db.getPersistantWorkForSession(params.sessionId!)
      return { work: work ?? null, evidence: work ? db.getPersistantWorkEvidence(work.id) : null }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workUpdate',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkUpdateParams,
    handler: (params, { runtime }) => ({
      work: runtime
        .getOrchestrationDb()
        .updatePersistantWork(params.workId, params.expectedRevision, {
          ...(params.project !== undefined ? { project: params.project ?? null } : {}),
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.objective !== undefined ? { objective: params.objective } : {}),
          ...(params.acceptance !== undefined ? { acceptance: params.acceptance } : {}),
          ...(params.authority !== undefined ? { authority: params.authority } : {}),
          ...(params.state !== undefined ? { state: params.state } : {})
        })
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workBoard',
    access: { kind: 'reads', collection: true, targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkBoardParams,
    handler: (_params, { runtime }) => ({
      items: runtime.getOrchestrationDb().getPersistantWorkBoard(),
      summary: runtime.getOrchestrationDb().getPersistantManagementSummary()
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workBindSession',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkBindSessionParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      db.bindPersistantWorkSession(params.workId, params.sessionId)
      return { work: db.getPersistantWork(params.workId) ?? null }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.persistant.workList',
    access: { kind: 'reads', collection: true, targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: PersistantWorkListParams,
    handler: (params, { runtime }) => ({
      works: runtime.getOrchestrationDb().listPersistantWorks(params.project)
    })
  })
] as const
