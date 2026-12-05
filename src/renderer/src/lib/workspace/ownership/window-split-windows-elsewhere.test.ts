import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { splitWindowsElsewhere } from './window-ownership-client'

const WS = 'repo-a::/ws1'

const snapshot: WindowOwnershipSnapshot = {
  claims: [],
  ownerByWorkspace: {},
  splitByWorkspace: {
    [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS)]: [
      { windowKey: 'w4', tabIds: ['t1'] },
      { windowKey: 'w5', tabIds: ['t2'] }
    ]
  }
}

describe('splitWindowsElsewhere', () => {
  it('never lists the asking tab window as holding tabs elsewhere', () => {
    expect(
      splitWindowsElsewhere(WS, LOCAL_EXECUTION_HOST_ID, snapshot, 'w4').map((w) => w.windowKey)
    ).toEqual(['w5'])
  })

  it('lists every tab window to the workspace owner', () => {
    expect(
      splitWindowsElsewhere(WS, LOCAL_EXECUTION_HOST_ID, snapshot, 'main').map((w) => w.windowKey)
    ).toEqual(['w4', 'w5'])
  })
})
