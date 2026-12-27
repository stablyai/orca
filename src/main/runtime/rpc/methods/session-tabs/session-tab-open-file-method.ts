import { defineLayoutWriteMethod } from '../../layout-write-method'
import { OpenFileTab } from '../../../../../shared/rpc-contract/session-tabs/session-tab-open-file-params'
import { resolveSessionTabTarget } from './session-tab-target'

/** A teammate's file tab in their agent's Home (teammate-rules.ts, rule 4): their own workspace holds
 *  it; nothing opens in the host's window. Everyone else opens files there with `files.open`. */
export const SESSION_TAB_OPEN_FILE_METHOD = defineLayoutWriteMethod({
  name: 'session.tabs.openFile',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: OpenFileTab,
  handler: async (params, context) => {
    const tabTarget = await resolveSessionTabTarget(params, context)
    return context.runtime.parts.commands.tabListFiles.open(
      params.worktree,
      {
        relativePath: params.relativePath,
        mode: params.mode ?? 'edit',
        ...(params.oldPath ? { oldPath: params.oldPath } : {})
      },
      {
        person: tabTarget.person,
        ...(tabTarget.clientNavigationId
          ? { clientNavigationId: tabTarget.clientNavigationId }
          : {}),
        ...(params.activate === false ? { activate: false } : {})
      }
    )
  }
})
