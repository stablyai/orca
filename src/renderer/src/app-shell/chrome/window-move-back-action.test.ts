// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID as HOST } from '../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { useMoveBackDestinationLabel } from './window-move-back-action'

const bot: WindowClaim = { kind: 'bot', hostId: HOST, homeWorkspaceKey: 'folder:b', botId: 'b' }
const nested: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo::/nested' }
const plain: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-2::/plain' }

afterEach(() => {
  cleanup()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it.each([
  [[bot, plain], 'Move to Main Window'],
  [[bot, nested], 'Move Back'],
  [[nested], 'Move back to project window']
])('names where the window’s contents really go (%#)', (claims, label) => {
  vi.stubGlobal('api', { ownership: { windowKey: 'win-mixed', windowKind: 'bot' } })
  setWindowOwnershipSnapshot({
    claims: [
      { windowKey: 'win-project', claims: [{ kind: 'project', hostId: HOST, repoId: 'repo' }] },
      { windowKey: 'win-mixed', claims }
    ],
    ownerByWorkspace: {},
    releaseOwnerByWorkspace: { [workspaceIdentityOf(HOST, 'repo::/nested')]: 'win-project' }
  })
  expect(renderHook(() => useMoveBackDestinationLabel()).result.current).toBe(label)
})
