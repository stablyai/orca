import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useAppStore } from '@/store/index'
import { migrateLegacyStructuredChatCustomLabel } from './structured-chat-rename'

type LayoutAnswers = { shown?: () => void; refused?: () => void }

const { callRuntimeRpcMock, sendTabChangeMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  sendTabChangeMock:
    vi.fn<
      (
        state: unknown,
        tab: Pick<Tab, 'id' | 'worktreeId'> | undefined,
        change: (tabId: string) => unknown,
        local: () => void,
        answers?: LayoutAnswers
      ) => boolean
    >()
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/store/terminals/tabs/presentation/tab-change-through-layout-owner', () => ({
  sendTabChangeToLayoutOwner: (...args: Parameters<typeof sendTabChangeMock>) =>
    sendTabChangeMock(...args)
}))

const WORKTREE = 'repo::/work'
const TAB_ID = 'tab-1'
const SESSION_ID = 'session-1'
const LOCAL: RuntimeClientTarget = { kind: 'local' }

function setChatTab(overrides: Partial<Tab> = {}): void {
  const tab: Tab = {
    id: TAB_ID,
    entityId: SESSION_ID,
    groupId: 'group-1',
    worktreeId: WORKTREE,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: 'Claude Chat',
    customLabel: 'Old Name',
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
  useAppStore.setState({ unifiedTabsByWorktree: { [WORKTREE]: [tab] } })
}

const currentCustomLabel = (): string | null | undefined =>
  useAppStore.getState().unifiedTabsByWorktree[WORKTREE]?.find((entry) => entry.id === TAB_ID)
    ?.customLabel

const migrate = (alias: string) =>
  migrateLegacyStructuredChatCustomLabel(useAppStore.getState, WORKTREE, TAB_ID, alias, LOCAL)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('migrateLegacyStructuredChatCustomLabel', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY])
    callRuntimeRpcMock.mockReset()
    sendTabChangeMock.mockReset()
    sendTabChangeMock.mockImplementation((_state, _tab, _change, _local, answers) => {
      answers?.shown?.()
      return true
    })
  })

  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    setLocalRuntimeCapabilitiesForTests(null)
  })

  it('keeps customLabel untouched on upload error or missing rename capability', async () => {
    setChatTab({ customLabel: 'Old Name' })
    callRuntimeRpcMock.mockRejectedValueOnce(new Error('transport lost'))
    expect(await migrate('Old Name')).toBe('failed')
    expect(currentCustomLabel()).toBe('Old Name')
    expect(sendTabChangeMock).not.toHaveBeenCalled()

    setLocalRuntimeCapabilitiesForTests([])
    callRuntimeRpcMock.mockReset()
    expect(await migrate('Old Name')).toBe('failed')
    expect(currentCustomLabel()).toBe('Old Name')
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(sendTabChangeMock).not.toHaveBeenCalled()
  })

  it('uploads legacyAlias before drop, keeps host user names, and drops blanks', async () => {
    const order: string[] = []
    setChatTab({ customLabel: '  Old   Name  ' })
    callRuntimeRpcMock.mockImplementationOnce(async () => {
      order.push('rename')
      return { name: 'Old Name', applied: true }
    })
    sendTabChangeMock.mockImplementationOnce((_state, _tab, change, _local, answers) => {
      order.push('drop')
      expect(change(TAB_ID)).toMatchObject({
        type: 'renameTab',
        tabId: TAB_ID,
        kind: 'custom',
        title: null,
        expected: { entityId: SESSION_ID, executionHostId: 'local', customTitle: '  Old   Name  ' }
      })
      answers?.shown?.()
      return true
    })
    expect(await migrate('  Old   Name  ')).toBe('ready')
    expect(order).toEqual(['rename', 'drop'])
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(LOCAL, 'agentSession.rename', {
      sessionId: SESSION_ID,
      name: 'Old Name',
      legacyAlias: true
    })
    expect(currentCustomLabel()).toBeNull()

    setChatTab({ customLabel: 'Stale Alias' })
    callRuntimeRpcMock.mockResolvedValueOnce({ name: 'Host Title', applied: false })
    expect(await migrate('Stale Alias')).toBe('ready')
    expect(currentCustomLabel()).toBeNull()

    callRuntimeRpcMock.mockReset()
    setChatTab({ customLabel: '   ' })
    expect(await migrate('   ')).toBe('ready')
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(currentCustomLabel()).toBeNull()
  })

  it('checks owner mismatch, concurrent edit or close, and refused-drop re-read', async () => {
    setChatTab({ executionHostId: 'runtime:env-other', customLabel: 'Old Name' })
    expect(await migrate('Old Name')).toBe('failed')
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(sendTabChangeMock).not.toHaveBeenCalled()

    setChatTab({ customLabel: 'Old Name' })
    const editUpload = deferred<{ name: string; applied: boolean }>()
    callRuntimeRpcMock.mockReturnValueOnce(editUpload.promise)
    const editPending = migrate('Old Name')
    setChatTab({ customLabel: 'Typed While Uploading' })
    editUpload.resolve({ name: 'Old Name', applied: true })
    expect(await editPending).toBe('aborted')
    expect(currentCustomLabel()).toBe('Typed While Uploading')
    expect(sendTabChangeMock).not.toHaveBeenCalled()

    setChatTab({ customLabel: 'Old Name' })
    const closeUpload = deferred<{ name: string; applied: boolean }>()
    callRuntimeRpcMock.mockReturnValueOnce(closeUpload.promise)
    const closePending = migrate('Old Name')
    useAppStore.setState({ unifiedTabsByWorktree: { [WORKTREE]: [] } })
    closeUpload.resolve({ name: 'Old Name', applied: true })
    expect(await closePending).toBe('aborted')
    expect(sendTabChangeMock).not.toHaveBeenCalled()

    setChatTab({ customLabel: 'Old Name' })
    callRuntimeRpcMock.mockResolvedValueOnce({ name: 'Old Name', applied: true })
    sendTabChangeMock.mockImplementationOnce((_state, _tab, _change, _local, answers) => {
      setChatTab({ customLabel: null })
      answers?.refused?.()
      return true
    })
    expect(await migrate('Old Name')).toBe('ready')

    setChatTab({ customLabel: 'Old Name' })
    callRuntimeRpcMock.mockResolvedValueOnce({ name: 'Old Name', applied: true })
    sendTabChangeMock.mockImplementationOnce((_state, _tab, _change, _local, answers) => {
      answers?.refused?.()
      return true
    })
    expect(await migrate('Old Name')).toBe('failed')
    expect(currentCustomLabel()).toBe('Old Name')
  })
})
