import { defineMethod } from '../../core'
import {
  ReadMarkdownTab,
  SaveMarkdownTab
} from '../../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { resolveSessionTabTarget } from './session-tab-target'

export const SESSION_TAB_MARKDOWN_METHODS = [
  defineMethod({
    name: 'markdown.readTab',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: ReadMarkdownTab,
    handler: async (params, context) => {
      const tabTarget = await resolveSessionTabTarget(params, context)
      return context.runtime.parts.commands.mobileMarkdownTabs.read(
        tabTarget.selector,
        params.tabId
      )
    }
  }),
  defineMethod({
    name: 'markdown.saveTab',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: SaveMarkdownTab,
    handler: async (params, context) => {
      const tabTarget = await resolveSessionTabTarget(params, context)
      return context.runtime.parts.commands.mobileMarkdownTabs.save(
        tabTarget.selector,
        params.tabId,
        params.baseVersion,
        params.content
      )
    }
  })
]
