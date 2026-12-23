import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { delegatedMobileSessionTabClose } from '../../../session-lifecycle/close/mobile-session-tab-close-outcome'
import type { RpcContext } from '../../core'
import { LOCAL_CLI_RPC_CALLER } from '../../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../../callers/rpc-caller-scope'
import { SESSION_TAB_CLOSE_METHODS } from './session-tab-close-methods'

const WORKTREE = 'repo-1::/work/a'
const TAB_ID = 'tab-editor-1'

function getCloseHandler() {
  for (const method of SESSION_TAB_CLOSE_METHODS) {
    if (method.name === 'session.tabs.close') {
      return method.handler
    }
  }
  throw new Error('session.tabs.close method not found')
}

function makeVisibleEditorTabsFrame(): RuntimeMobileSessionTabsResult {
  return {
    worktree: WORKTREE,
    publicationEpoch: 'published',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: TAB_ID,
    activeTabType: 'file',
    tabs: [
      {
        id: TAB_ID,
        type: 'file',
        title: 'App.tsx',
        filePath: '/work/a/src/App.tsx',
        relativePath: 'src/App.tsx',
        language: 'typescript',
        mode: 'edit',
        isDirty: false,
        isActive: true,
        isPinned: false
      }
    ]
  }
}

function setupCloseRuntime() {
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'getRuntimeId').mockReturnValue('rt-test')
  vi.spyOn(runtime, 'tabListSelectorOf').mockResolvedValue(WORKTREE)
  vi.spyOn(runtime, 'getExplicitSessionWorktreeIdSelector').mockReturnValue(null)
  vi.spyOn(runtime, 'listMobileSessionTabs').mockResolvedValue(makeVisibleEditorTabsFrame())
  const closeSpy = vi
    .spyOn(runtime, 'closeMobileSessionTab')
    .mockResolvedValue(delegatedMobileSessionTabClose())
  return { runtime, closeSpy }
}

describe('session.tabs.close allowWindowEditorForce gating', () => {
  const handler = getCloseHandler()

  it('passes allowWindowEditorForce: true only for a local CLI caller with no paired/scoped/plugin context', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      caller: LOCAL_CLI_RPC_CALLER
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledWith(
      WORKTREE,
      TAB_ID,
      expect.objectContaining({ force: true, allowWindowEditorForce: true })
    )
  })

  it('passes allowWindowEditorForce: true for a local CLI caller with explicit owner callerScope', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      caller: LOCAL_CLI_RPC_CALLER,
      callerScope: OWNER_RPC_CALLER_SCOPE
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledWith(
      WORKTREE,
      TAB_ID,
      expect.objectContaining({ force: true, allowWindowEditorForce: true })
    )
  })

  it('does not pass allowWindowEditorForce: true for paired desktop runtime callers', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      clientKind: 'runtime',
      pairedDeviceId: 'desk-b',
      caller: { kind: 'paired-device', deviceId: 'desk-b' }
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy.mock.calls[0]?.[2]?.allowWindowEditorForce).not.toBe(true)
  })

  it('does not pass allowWindowEditorForce: true for paired CLI-agent runtime callers', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      clientKind: 'runtime',
      pairedDeviceId: 'desk-b',
      caller: { kind: 'paired-device', deviceId: 'desk-b', agent: true }
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy.mock.calls[0]?.[2]?.allowWindowEditorForce).not.toBe(true)
  })

  it('does not pass allowWindowEditorForce: true for paired mobile callers', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      clientKind: 'mobile',
      pairedDeviceId: 'phone-1',
      caller: { kind: 'paired-device', deviceId: 'phone-1' }
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy.mock.calls[0]?.[2]?.allowWindowEditorForce).not.toBe(true)
  })

  it('does not pass allowWindowEditorForce: true when callerScope is set (bot-share)', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      caller: LOCAL_CLI_RPC_CALLER,
      callerScope: {
        kind: 'bot-share',
        botId: 'bot-1',
        accountId: 'acct-1',
        workspaceTier: true
      }
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy.mock.calls[0]?.[2]?.allowWindowEditorForce).not.toBe(true)
  })

  it('does not pass allowWindowEditorForce: true for plugin callers', async () => {
    const { runtime, closeSpy } = setupCloseRuntime()
    const context: RpcContext = {
      runtime,
      caller: LOCAL_CLI_RPC_CALLER,
      plugin: { key: 'acme.editor', name: 'Acme Editor' }
    }

    await handler({ worktree: WORKTREE, tabId: TAB_ID, reason: 'user', force: true }, context)

    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy.mock.calls[0]?.[2]?.allowWindowEditorForce).not.toBe(true)
  })
})
