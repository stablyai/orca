import { notShared, defineMethod } from '../../../core'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import {
  ConfigureDescriptionField,
  Connect,
  SelectSite,
  SiteSelection
} from '../../../../../../shared/rpc-contract/jira/jira-params'

const JIRA_ACCESS_CHANGE_REFUSAL =
  "An agent's CLI cannot change this server's Jira access over a pairing. Change Jira access in Orca Settings > Integrations."

export const JIRA_CONNECTION_METHODS = [
  defineMethod({
    name: 'jira.connect',
    ...notShared('accounts-admin'),
    params: Connect,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraConnect({
        siteUrl: params.siteUrl.trim(),
        email: params.email?.trim() ?? '',
        apiToken: params.apiToken.trim(),
        authType: params.authType
      })
    }
  }),
  defineMethod({
    name: 'jira.disconnect',
    ...notShared('accounts-admin'),
    params: SiteSelection,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraDisconnect(params?.siteId)
    }
  }),
  defineMethod({
    name: 'jira.selectSite',
    ...notShared('accounts-admin'),
    params: SelectSite,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(context, JIRA_ACCESS_CHANGE_REFUSAL)
      return context.runtime.jiraSelectSite(params.siteId.trim())
    }
  }),
  defineMethod({
    name: 'jira.configureDescriptionField',
    ...notShared('accounts-admin'),
    params: ConfigureDescriptionField,
    handler: async (params, context) => {
      assertIntegrationCredentialCaller(
        context,
        "An agent's forwarded CLI cannot change this host's Jira description mapping. Run orca jira configure on the host that stores the connection."
      )
      return context.runtime.jiraConfigureDescriptionField(
        params.siteId.trim(),
        params.descriptionField
      )
    }
  })
]
