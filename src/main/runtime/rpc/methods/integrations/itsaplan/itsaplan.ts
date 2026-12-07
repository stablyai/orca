import { defineMethod, notShared } from '../../../core'
import {
  AddComment,
  Connect,
  CreateIssue,
  DetectApiUrl,
  IssueId,
  ListIssues,
  ListProjects,
  ProjectRef,
  UpdateIssue
} from '../../../../../../shared/rpc-contract/itsaplan/itsaplan-params'

export const ITSAPLAN_METHODS = [
  defineMethod({
    name: 'itsaplan.detectApiUrl',
    ...notShared('workspace'),
    params: DetectApiUrl,
    handler: async (params, { runtime }) => runtime.itsaplanDetectApiUrl(params)
  }),
  defineMethod({
    name: 'itsaplan.connect',
    ...notShared('accounts-admin'),
    params: Connect,
    handler: async (params, { runtime }) => runtime.itsaplanConnect(params)
  }),
  defineMethod({
    name: 'itsaplan.disconnect',
    ...notShared('accounts-admin'),
    params: null,
    handler: async (_params, { runtime }) => runtime.itsaplanDisconnect()
  }),
  defineMethod({
    name: 'itsaplan.status',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => runtime.itsaplanStatus()
  }),
  defineMethod({
    name: 'itsaplan.testConnection',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => runtime.itsaplanTestConnection()
  }),
  defineMethod({
    name: 'itsaplan.listProjects',
    ...notShared('workspace'),
    params: ListProjects,
    handler: async (params, { runtime }) => runtime.itsaplanListProjects(params)
  }),
  defineMethod({
    name: 'itsaplan.getProjectMetadata',
    ...notShared('workspace'),
    params: ProjectRef,
    handler: async (params, { runtime }) => runtime.itsaplanGetProjectMetadata(params)
  }),
  defineMethod({
    name: 'itsaplan.listIssues',
    ...notShared('workspace'),
    params: ListIssues,
    handler: async (params, { runtime }) => runtime.itsaplanListIssues(params)
  }),
  defineMethod({
    name: 'itsaplan.getIssue',
    ...notShared('workspace'),
    params: IssueId,
    handler: async (params, { runtime }) => runtime.itsaplanGetIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.createIssue',
    ...notShared('workspace'),
    params: CreateIssue,
    handler: async (params, { runtime }) => runtime.itsaplanCreateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.updateIssue',
    ...notShared('workspace'),
    params: UpdateIssue,
    handler: async (params, { runtime }) => runtime.itsaplanUpdateIssue(params)
  }),
  defineMethod({
    name: 'itsaplan.addComment',
    ...notShared('workspace'),
    params: AddComment,
    handler: async (params, { runtime }) => runtime.itsaplanAddComment(params)
  })
]
