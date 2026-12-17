import { LayoutSetTabGroupParams } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-tab-group-params'
import { defineLayoutWriteMethod } from '../../layout-write-method'

// The CLI's --group and set-group: one tab into a folder named by the caller.
export const LAYOUT_SET_TAB_GROUP_METHOD = defineLayoutWriteMethod({
  name: 'layout.setTabGroup',
  permission: 'workspace',
  share: 'not-shared',
  params: LayoutSetTabGroupParams,
  handler: async (params, { runtime }) => ({
    tabGroup: await runtime.setTabGroup(
      params.terminal !== undefined
        ? { terminal: params.terminal }
        : { sessionId: params.sessionId! },
      params.group
    )
  })
})
