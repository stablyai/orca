import { afterEach, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { LayoutApplyParams } from '#shared/rpc-contract/workspace-layout/workspace-layout-params'
import { renameTab } from '#shared/workspace-layout/commands/workspace-layout-tab-rename'
import type { WorkspaceLayoutModel } from '#shared/workspace-layout/workspace-layout-model'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'

const WS = 'repo-1::/home/me/app'
const TAB_ID = 'chat-tab-1'
const ALIAS = 'Legacy alias'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
})

function localServerModel(): WorkspaceLayoutModel {
  return {
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaces: {
      [WS]: {
        worktreeId: WS,
        tabs: [
          {
            id: TAB_ID,
            kind: 'agent-session',
            entityId: 'session-1',
            createdAt: 1,
            customTitle: ALIAS,
            color: null
          }
        ],
        groups: [{ id: 'g-1', tabOrder: [TAB_ID] }]
      }
    },
    records: {},
    legacy: { terminalRowOwners: {} }
  }
}

function applyClear(environmentId: string, executionHostId: string) {
  cleanups.push(
    provideServerLayoutApplyRoutes(environmentId, () => ({
      environmentId,
      serverTabId: (id) => id,
      desktopTabId: (id) => id,
      redraw: () => {}
    }))
  )
  const routed = serverLayoutApplyFor(environmentId, WS, {
    type: 'renameTab',
    tabId: TAB_ID,
    kind: 'custom',
    title: null,
    expected: { entityId: 'session-1', executionHostId, customTitle: ALIAS }
  })
  if (!routed) {
    throw new Error('Expected routed renameTab command')
  }
  expect(routed.desktopMainWorkspace).toBeUndefined()
  const parsed = LayoutApplyParams.safeParse({ command: { ...routed.command, workspace: WS } })
  expect(parsed.success).toBe(true)
  const command = parsed.success ? parsed.data.command : null
  if (command?.type !== 'renameTab' || command.kind !== 'custom' || !command.expected) {
    throw new Error('Expected custom renameTab command')
  }
  const model = localServerModel()
  return { command, model, applied: renameTab(model, command) }
}

it('maps matching plain, WSL, and relayed-WSL hosts to local and clears customTitle', () => {
  const relayedWsl = 'relayed-wsl:desktopB:wsl%3AUbuntu'
  const cases: [string, string][] = [
    ['env-1', 'runtime:env-1'],
    ['wsl:Ubuntu', 'runtime:wsl:Ubuntu'],
    [relayedWsl, toRuntimeExecutionHostId(relayedWsl)]
  ]
  for (const [envId, hostId] of cases) {
    const { command, applied } = applyClear(envId, hostId)
    expect(command.expected.executionHostId).toBe('local')
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.model.workspaces[WS]?.tabs[0]?.customTitle).toBeNull()
    }
  }
})

it('maps mismatched hosts to empty string and refuses tab_not_found without clearing', () => {
  for (const hostId of ['local', 'runtime:other-env']) {
    const { command, model, applied } = applyClear('env-1', hostId)
    expect(command.expected.executionHostId).toBe('')
    expect(applied).toEqual({ ok: false, code: 'tab_not_found' })
    expect(model.workspaces[WS]?.tabs[0]?.customTitle).toBe(ALIAS)
  }
})
