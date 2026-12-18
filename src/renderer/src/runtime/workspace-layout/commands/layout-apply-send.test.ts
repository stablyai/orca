import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { provideServerLayoutApplyRoutes } from '../server/server-layout-apply-routes'
import { recordLayoutApply, sendLayoutApply } from './layout-apply-send'

type Reply = (value: unknown) => void
type RuntimeCall = { readonly method: string; readonly params?: unknown }
type EnvRuntimeCall = {
  readonly selector: string
  readonly method: string
  readonly params?: unknown
}

describe('a drawn layout change waiting on main', () => {
  let answer: Reply | null = null
  let calls: RuntimeCall[] = []
  let envCalls: EnvRuntimeCall[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    answer = null
    calls = []
    envCalls = []
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: (request: RuntimeCall) => {
            calls.push(request)
            return new Promise((resolve) => {
              answer = resolve
            })
          }
        },
        runtimeEnvironments: {
          call: (request: EnvRuntimeCall) => {
            if (request.method === 'status.get') {
              return Promise.resolve({
                id: 'status',
                ok: true,
                result: {
                  runtimeId: 'rt-wsl',
                  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                  minCompatibleRuntimeClientVersion: 1
                }
              })
            }
            envCalls.push(request)
            return new Promise(() => {})
          }
        }
      }
    })
  })

  afterEach(() => {
    clearRuntimeCompatibilityCache('wsl:Ubuntu')
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // Main can be minutes behind on queued commands; its older frames must not drop the drawn tab meanwhile.
  it('stays held until main replies, however long that takes', async () => {
    const state = { repos: [], worktreesByRepo: {}, detectedWorktreesByRepo: {} }
    recordLayoutApply(state, 'wt-1', {
      type: 'closeTabs',
      tabIds: ['tab-1']
    })
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(true)

    answer!({ id: 'layout-apply', ok: true, result: { ok: true, result: {} } })
    await vi.advanceTimersByTimeAsync(0)
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(false)
  })

  it('passes workspaceHostId only for split pure-client commands via desktop main', async () => {
    const envId = 'wsl:Ubuntu'
    const hostId = toRuntimeExecutionHostId(envId)
    const remoteWs = 'remote-repo::/home/ubuntu/app'
    const webTabId = toWebTerminalSurfaceTabId('server-tab-1')
    const stopRoute = provideServerLayoutApplyRoutes(envId, (worktreeId) =>
      worktreeId === remoteWs
        ? {
            environmentId: envId,
            holdsEmptyGroups: true,
            serverTabId: (id) => (id === webTabId ? 'server-tab-1' : null),
            desktopTabId: (id) => (id === 'server-tab-1' ? webTabId : id),
            redraw: () => {}
          }
        : null
    )
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-tab',
          claims: [
            {
              kind: 'group',
              hostId,
              workspaceKey: remoteWs,
              groupId: 'g-pop'
            }
          ]
        }
      ],
      ownerByWorkspace: {}
    })
    try {
      const state: Parameters<typeof sendLayoutApply>[0] = {
        repos: [],
        worktreesByRepo: {
          'remote-repo': [
            {
              id: remoteWs,
              repoId: 'remote-repo',
              hostId,
              runtimeOwnerEnvironmentId: envId
            }
          ]
        },
        detectedWorktreesByRepo: {},
        runtimeEnvironments: [{ id: envId }]
      }
      const sent = sendLayoutApply(
        state,
        remoteWs,
        {
          type: 'splitGroup',
          tabId: webTabId,
          besideGroupId: 'g-pop',
          direction: 'right'
        },
        { apply: () => {}, asToday: () => {} }
      )
      expect(sent).toBe(true)
      expect(calls).toEqual([
        {
          method: 'layout.apply',
          params: {
            command: {
              type: 'splitGroup',
              workspace: remoteWs,
              tabId: webTabId,
              besideGroupId: 'g-pop',
              direction: 'right'
            },
            workspaceHostId: 'runtime:wsl%3AUbuntu'
          }
        }
      ])

      // Direct remote-server command (viaDesktopMain undefined) must omit workspaceHostId.
      calls.length = 0
      envCalls.length = 0
      const directSent = sendLayoutApply(
        state,
        remoteWs,
        {
          type: 'setGroupRatios',
          ratios: []
        },
        { apply: () => {}, asToday: () => {} }
      )
      expect(directSent).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toEqual([])
      expect(envCalls).toHaveLength(1)
      expect(envCalls[0]).toMatchObject({
        selector: envId,
        method: 'layout.apply'
      })
      expect(envCalls[0]!.params).toEqual({
        command: {
          type: 'setGroupRatios',
          workspace: remoteWs,
          ratios: []
        }
      })

      calls.length = 0
      const localSent = sendLayoutApply(
        { repos: [], worktreesByRepo: {}, detectedWorktreesByRepo: {} },
        'local-repo::/work/local',
        {
          type: 'splitGroup',
          tabId: 'local-tab-1',
          besideGroupId: 'g-local',
          direction: 'right'
        },
        { apply: () => {}, asToday: () => {} }
      )
      expect(localSent).toBe(true)
      expect(calls).toEqual([
        {
          method: 'layout.apply',
          params: {
            command: {
              type: 'splitGroup',
              workspace: 'local-repo::/work/local',
              tabId: 'local-tab-1',
              besideGroupId: 'g-local',
              direction: 'right'
            }
          }
        }
      ])
    } finally {
      stopRoute()
    }
  })
})
