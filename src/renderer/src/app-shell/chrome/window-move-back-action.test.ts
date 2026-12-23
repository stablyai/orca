// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID as HOST } from '../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { useAppStore } from '@/store'
import { useMoveBackDestinationLabel } from './window-move-back-action'

const bot: WindowClaim = { kind: 'bot', hostId: HOST, homeWorkspaceKey: 'folder:b', botId: 'b' }
const nested: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo::/nested' }
const plain: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-2::/plain' }

afterEach(() => {
  cleanup()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it('counts the tabs of a tab window, not its strips', () => {
  const strip: WindowClaim = { kind: 'group', hostId: HOST, workspaceKey: 'repo::/w', groupId: 'g' }
  vi.stubGlobal('api', { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } })
  setWindowOwnershipSnapshot({
    claims: [{ windowKey: 'win-tabs', claims: [strip] }],
    ownerByWorkspace: {}
  })
  useAppStore.setState({
    groupsByWorktree: {
      'repo::/w': [{ id: 'g', worktreeId: 'repo::/w', activeTabId: 'a', tabOrder: ['a', 'b', 'c'] }]
    }
  })
  expect(renderHook(() => useMoveBackDestinationLabel()).result.current).toBe(
    'Move all 3 to Main Window'
  )
})

it.each([
  [[bot], 'Move to Main Window'],
  [[bot, plain], 'Move all 2 to Main Window'],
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
