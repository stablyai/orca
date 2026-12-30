import { afterEach, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import {
  build,
  testContext
} from '#shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { captureAgentGroupSource } from '@/store/slices/tabs/agent-file-placement'
import { openStructuredAgentSessionProvisionalTab } from '../structured-agent-session-launch-surface'
import * as routing from '../routing/agent-session-launch-plan'
import { launchAgentInNewTabWithOutcome } from './launch-agent-in-new-tab'

// Paired chats draw in the renderer when the host does not own this open.
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: vi.fn(() => false)
}))

const host = 'runtime:paired'
const workspace = 'destination'
const plan: routing.AgentSessionLaunchPlan = {
  route: 'structured-native-chat',
  requestedSurface: 'chat',
  requestId: 'request',
  worktreeId: workspace,
  agent: 'codex',
  executionHostId: host,
  begin: () => ({
    sessionId: 'new',
    executionHostId: host,
    settlement: Promise.resolve({ kind: 'structured', sessionId: 'new' }),
    cancel: () => {}
  }),
  launch: async () => null
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(sendLayoutApply).mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function launch() {
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ separateAgentAndFileTabs: true })
  })
  const editor = useAppStore.getState().createUnifiedTab(workspace, 'editor', {
    id: 'file',
    entityId: 'file',
    executionHostId: host
  })
  const answer = Promise.withResolvers<void>()
  vi.spyOn(routing, 'awaitStructuredRouteHostAnswer').mockReturnValue(answer.promise)
  vi.spyOn(routing, 'planAgentSessionLaunch').mockReturnValue(plan)
  const result = launchAgentInNewTabWithOutcome({
    requestId: 'request',
    agent: 'codex',
    worktreeId: workspace,
    workspaceExecutionHostId: host,
    preferAgentGroup: true,
    beforeSurfaceOpen: () => {
      useAppStore.setState({
        activeWorktreeId: workspace,
        activeWorkspaceExecutionHostId: host,
        activeView: 'terminal'
      })
    }
  })
  if (!result || 'refused' in result) {
    throw new Error('launch refused')
  }
  return {
    editor,
    async finish() {
      answer.resolve()
      await result.structuredSettlement
    }
  }
}

it('uses the newly revealed workspace when the route settles after a sidebar launch', async () => {
  useAppStore.setState({ activeWorktreeId: 'other', activeWorkspaceExecutionHostId: 'local' })
  const { editor, finish } = launch()
  await finish()
  const state = useAppStore.getState()
  expect(selectActiveTabForWorktree(state, workspace)?.entityId).toBe('new')
  expect(state.groupsByWorktree[workspace].find((g) => g.id === editor.groupId)?.tabOrder).toEqual([
    'file'
  ])
})

it('selects the existing agent group when the launch itself leaves Settings', async () => {
  useAppStore.setState({
    activeWorktreeId: workspace,
    activeWorkspaceExecutionHostId: host,
    activeView: 'settings'
  })
  const { editor, finish } = launch()
  const other = useAppStore.getState().createUnifiedTab(workspace, 'agent-session', {
    id: 'old',
    entityId: 'old',
    executionHostId: host,
    split: { sourceGroupId: editor.groupId, splitDirection: 'right', activate: false }
  })
  await finish()
  expect(selectActiveTabForWorktree(useAppStore.getState(), workspace)).toMatchObject({
    entityId: 'new',
    groupId: other.groupId
  })
})

it.each(['tab', 'group', 'view', 'host', 'workspace'])(
  'does not reveal the destination over a new %s selection while waiting for the route',
  async (change) => {
    useAppStore.setState({ activeWorktreeId: 'other', activeWorkspaceExecutionHostId: 'local' })
    const { groupId } = useAppStore.getState().createUnifiedTab('other', 'editor', {
      id: 'one',
      entityId: 'one'
    })
    const { finish } = launch()
    if (change === 'view') {
      useAppStore.getState().setActiveView('activity')
    } else if (change === 'host') {
      useAppStore.setState({ activeWorkspaceExecutionHostId: 'runtime:other' })
    } else if (change === 'workspace') {
      useAppStore.setState({ activeWorktreeId: 'another' })
    } else {
      useAppStore.getState().createUnifiedTab('other', 'editor', {
        id: 'two',
        entityId: 'two',
        split: change === 'group' ? { sourceGroupId: groupId, splitDirection: 'right' } : undefined
      })
    }
    await finish()
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(change === 'workspace' ? 'another' : 'other')
    expect(state.unifiedTabsByWorktree[workspace].map((t) => t.id)).toEqual(['file'])
  }
)

it.each([true, false])(
  'respects a late manual split with activate=%s while the layout owner is deciding',
  async (activate) => {
    let draw: (() => void) | undefined
    vi.mocked(sendLayoutApply).mockImplementation((_state, _id, command, handlers) => {
      if (command.type !== 'openAgentSessionTab') {
        return false
      }
      draw = handlers.asToday
      return true
    })
    const { editor, finish } = launch()
    await finish()
    useAppStore.getState().createUnifiedTab(workspace, 'editor', {
      id: 'other',
      entityId: 'other',
      executionHostId: host,
      split: { sourceGroupId: editor.groupId, splitDirection: 'right', activate }
    })
    draw?.()
    const state = useAppStore.getState()
    expect(state.unifiedTabsByWorktree[workspace].some((tab) => tab.entityId === 'new')).toBe(true)
    expect(selectActiveTabForWorktree(state, workspace)?.entityId).toBe(activate ? 'other' : 'new')
    expect(state.groupsByWorktree[workspace]).toHaveLength(2)
  }
)

it('keeps two simultaneous chat opens together before the first host frame arrives', () => {
  useAppStore.setState({
    activeWorktreeId: workspace,
    activeWorkspaceExecutionHostId: 'local',
    settings: createGlobalSettingsFixture({ separateAgentAndFileTabs: true })
  })
  const { groupId } = useAppStore
    .getState()
    .createUnifiedTab(workspace, 'editor', { id: 'file', entityId: '/w/a.ts' })
  const context = testContext()
  let { model } = build(context, [
    {
      type: 'openEditorTab',
      workspace,
      groupId,
      tabId: 'file',
      fileId: '/w/a.ts',
      contentType: 'editor',
      file: { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    }
  ])
  const release: (() => void)[] = []
  vi.mocked(sendLayoutApply).mockImplementation((_state, id, command, handlers) => {
    if (command.type !== 'openAgentSessionTab') {
      return false
    }
    model = build(context, [{ ...command, workspace: id }], model).model
    release.push(() => handlers.refused?.('call_failed'))
    return true
  })
  try {
    for (const sessionId of ['one', 'two']) {
      openStructuredAgentSessionProvisionalTab({
        worktreeId: workspace,
        executionHostId: 'local',
        agent: 'codex',
        sessionId,
        agentGroupSource: captureAgentGroupSource(useAppStore.getState(), workspace, true)
      })
    }
    expect(model.workspaces[workspace].groups.map((g) => g.tabOrder)).toEqual([
      ['file'],
      ['structured-agent-session-one', 'structured-agent-session-two']
    ])
  } finally {
    for (const finish of release) {
      finish()
    }
  }
})
