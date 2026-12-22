import { notShared, defineMethod } from '../../../core'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import { normalizeNotionTaskSource } from '../../../../../../shared/notion/notion-task-source'
import {
  AssignConnection,
  Connect,
  GetDataSourceSchema,
  GetTask,
  UpdateTaskStatus,
  AddTaskComment,
  ListTasks,
  NotionOrganisation,
  SetTaskMapping
} from '../../../../../../shared/rpc-contract/notion/notion-params'

const NOTION_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's Notion access over a pairing. Change Notion access in Quibo Settings > Integrations."

export const NOTION_METHODS = [
  defineMethod({
    name: 'notion.connect',
    ...notShared('accounts-admin'),
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, NOTION_ACCESS_CHANGE_REFUSAL)
      return context.runtime.notionConnect(params)
    }
  }),
  defineMethod({
    name: 'notion.disconnect',
    ...notShared('accounts-admin'),
    params: NotionOrganisation,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, NOTION_ACCESS_CHANGE_REFUSAL)
      return context.runtime.notionDisconnect(params)
    }
  }),
  defineMethod({
    name: 'notion.assignConnection',
    ...notShared('accounts-admin'),
    params: AssignConnection,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, NOTION_ACCESS_CHANGE_REFUSAL)
      const { assignSharedConnection } =
        await import('../../../../../notion/organisation-connections')
      return assignSharedConnection(params.organisationId)
    }
  }),
  defineMethod({
    name: 'notion.status',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionStatus(params)
  }),
  defineMethod({
    name: 'notion.readStatus',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionReadStatus(params)
  }),
  defineMethod({
    name: 'notion.testConnection',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionTestConnection(params)
  }),
  defineMethod({
    name: 'notion.listDataSources',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionListDataSources(params)
  }),
  defineMethod({
    name: 'notion.getDataSourceSchema',
    ...notShared('workspace'),
    params: GetDataSourceSchema,
    handler: async (params, { runtime }) => runtime.notionGetDataSourceSchema(params)
  }),
  defineMethod({
    name: 'notion.listTasks',
    ...notShared('workspace'),
    params: ListTasks,
    handler: async (params, { runtime }) => runtime.notionListTasks(params)
  }),
  defineMethod({
    name: 'notion.listBoardTickets',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionListBoardTickets(params)
  }),
  defineMethod({
    name: 'notion.syncBoardTickets',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionSyncBoardTickets(params)
  }),
  defineMethod({
    name: 'notion.updateTaskStatus',
    ...notShared('workspace'),
    params: UpdateTaskStatus,
    handler: async (params, { runtime }) => runtime.notionUpdateTaskStatus(params)
  }),
  defineMethod({
    name: 'notion.addTaskComment',
    ...notShared('workspace'),
    params: AddTaskComment,
    handler: async (params, { runtime }) => runtime.notionAddTaskComment(params)
  }),
  defineMethod({
    name: 'notion.getTask',
    ...notShared('workspace'),
    params: GetTask,
    handler: async (params, { runtime }) => runtime.notionGetTask(params)
  }),
  defineMethod({
    name: 'notion.getTaskMappings',
    ...notShared('workspace'),
    params: NotionOrganisation,
    handler: async (params, { runtime }) => runtime.notionGetTaskMappings(params)
  }),
  defineMethod({
    name: 'notion.setTaskMapping',
    ...notShared('workspace'),
    params: SetTaskMapping,
    handler: async (params, { runtime }) => {
      const mapping = normalizeNotionTaskSource(params.mapping)
      if (mapping === undefined) {
        return { ok: false, error: 'That Notion database mapping is not valid.' }
      }
      return runtime.notionSetTaskMapping({
        organisationId: params.organisationId,
        repoId: params.repoId,
        mapping
      })
    }
  })
]
