import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { pluginHostRenderer as renderer } from './plugin-host-runtime-call'

export const PLUGIN_JIRA_ISSUE_OPEN_HANDLERS = {
  'tasks.openJiraIssue': bind(
    PLUGIN_HOST_API['tasks.openJiraIssue'],
    async ({ url }, { services, scope }) => {
      scope.assertActive()
      // Tasks and the person's Jira connection live in Orca's window, which reads the issue first;
      // headless serve has no window and refuses with `unavailable`.
      return { opened: await renderer(services).openJiraIssue(url) }
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
