// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AcknowledgedWorkspaceSessionEntries } from '../../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import { patchHostSlice } from '../../../lib/workspace/persistence/workspace-session-host-entries-write'
import { withFallback } from '../web-fallback-api'
import {
  createWebWorkspaceSessionApi,
  getStoredWorkspaceSession
} from './web-workspace-session-api'

afterEach(() => {
  window.localStorage.clear()
})

it('persists a browser host session write even though the store has no entries patch', async () => {
  const session = createWebWorkspaceSessionApi().session
  if (!session) {
    throw new Error('the web preload API always installs a session namespace')
  }
  // installWebPreloadApi wraps the shim in the fallback proxy, which answers missing members.
  const api = withFallback({ session }, []).session

  await patchHostSlice(
    api,
    { activeWorktreeId: 'wt-1' },
    LOCAL_EXECUTION_HOST_ID,
    new AcknowledgedWorkspaceSessionEntries()
  )

  expect(getStoredWorkspaceSession().activeWorktreeId).toBe('wt-1')
})
