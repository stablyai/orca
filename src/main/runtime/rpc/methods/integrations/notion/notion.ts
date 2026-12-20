import { notShared, defineMethod } from '../../../core'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import { Connect } from '../../../../../../shared/rpc-contract/notion/notion-params'

const NOTION_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's Notion access over a pairing. Change Notion access in Quibo Settings > Integrations."

export const NOTION_METHODS = [
  defineMethod({
    name: 'notion.connect',
    ...notShared('accounts-admin'),
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, NOTION_ACCESS_CHANGE_REFUSAL)
      return context.runtime.notionConnect({ token: params.token })
    }
  }),
  defineMethod({
    name: 'notion.disconnect',
    ...notShared('accounts-admin'),
    params: null,
    handler: async (_params, context) => {
      assertIntegrationCredentialCaller(context, NOTION_ACCESS_CHANGE_REFUSAL)
      return context.runtime.notionDisconnect()
    }
  }),
  defineMethod({
    name: 'notion.status',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => runtime.notionStatus()
  }),
  defineMethod({
    name: 'notion.readStatus',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => runtime.notionReadStatus()
  }),
  defineMethod({
    name: 'notion.testConnection',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => runtime.notionTestConnection()
  })
]
