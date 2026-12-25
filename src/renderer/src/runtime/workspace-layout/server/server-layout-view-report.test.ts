import { describe, expect, it, vi } from 'vitest'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../../shared/remote-runtime/paired-request-budget'
import { createServerViewReport } from './server-layout-view-report'

const calls = vi.hoisted((): { method: string; params: unknown }[] => [])

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    calls.push({ method, params })
    return { ok: true }
  }
}))

describe('paired desktop view report', () => {
  it('splits a report that exceeds the paired params budget and keeps refresh identity on every batch', () => {
    calls.length = 0
    const report = createServerViewReport('env-1', {
      serverTabId: () => null,
      viewId: 'main',
      liveViewIds: () => ['main']
    })
    const pad = 'w'.repeat(2_000)
    const keys = Array.from({ length: 500 }, (_, index) => `ws-${index}`)
    const state = {
      activeGroupIdByWorktree: Object.fromEntries(keys.map((key) => [key, 'group-1'])),
      groupsByWorktree: Object.fromEntries(
        keys.map((key) => [key, [{ id: 'group-1', activeTabId: `${pad}-${key}` }]])
      ),
      tabsByWorktree: Object.fromEntries(keys.map((key) => [key, [{ id: `${pad}-${key}` }]])),
      terminalLayoutsByTabId: {}
    }
    report.update(state, new Set(keys))
    const viewCalls = calls.filter((call) => call.method === 'layout.reportView')
    expect(viewCalls.length).toBeGreaterThan(1)
    const reported = new Set<string>()
    for (const call of viewCalls) {
      expect(new TextEncoder().encode(JSON.stringify(call.params)).byteLength).toBeLessThanOrEqual(
        PAIRED_REQUEST_PARAMS_MAX_BYTES
      )
      expect(call.params).toMatchObject({
        refresh: true,
        viewId: 'main',
        liveViewIds: ['main']
      })
      if (
        typeof call.params !== 'object' ||
        call.params === null ||
        !('activeGroupByWorkspace' in call.params) ||
        typeof call.params.activeGroupByWorkspace !== 'object' ||
        call.params.activeGroupByWorkspace === null
      ) {
        throw new Error('layout.reportView params missing activeGroupByWorkspace')
      }
      for (const key of Object.keys(call.params.activeGroupByWorkspace)) {
        reported.add(key)
      }
    }
    expect(reported).toEqual(new Set(keys))
  })

  it('still sends refresh identity when a single workspace view exceeds the paired params budget', () => {
    calls.length = 0
    const pad = 'w'.repeat(2_000)
    const groups = Array.from({ length: 600 }, (_, index) => ({
      id: `group-${index}`,
      activeTabId: `${pad}-${index}`,
      recentTabIds: [`${pad}-${index}`]
    }))
    const report = createServerViewReport('env-1', {
      serverTabId: (_key, desktopTabId) => desktopTabId,
      viewId: 'main',
      liveViewIds: () => ['main']
    })
    report.update(
      {
        activeGroupIdByWorktree: { 'ws-0': 'group-0' },
        groupsByWorktree: { 'ws-0': groups },
        tabsByWorktree: { 'ws-0': groups.map((group) => ({ id: group.activeTabId })) },
        terminalLayoutsByTabId: {}
      },
      new Set(['ws-0']),
      true
    )
    const viewCalls = calls.filter((call) => call.method === 'layout.reportView')
    expect(viewCalls).toHaveLength(1)
    expect(viewCalls[0]?.params).toEqual({
      activeGroupByWorkspace: {},
      refresh: true,
      viewId: 'main',
      liveViewIds: ['main']
    })
    expect(
      new TextEncoder().encode(JSON.stringify(viewCalls[0]?.params)).byteLength
    ).toBeLessThanOrEqual(PAIRED_REQUEST_PARAMS_MAX_BYTES)
  })

  it('keeps an in-budget workspace when another workspace in the same refresh exceeds the cap', () => {
    calls.length = 0
    const pad = 'w'.repeat(2_000)
    const groups = Array.from({ length: 600 }, (_, index) => ({
      id: `group-${index}`,
      activeTabId: `${pad}-${index}`,
      recentTabIds: [`${pad}-${index}`]
    }))
    const report = createServerViewReport('env-1', {
      serverTabId: (_key, desktopTabId) => desktopTabId,
      viewId: 'main',
      liveViewIds: () => ['main']
    })
    report.update(
      {
        activeGroupIdByWorktree: { 'ws-over': 'group-0', 'ws-ok': 'group-ok' },
        groupsByWorktree: {
          'ws-over': groups,
          'ws-ok': [{ id: 'group-ok', activeTabId: 'tab-ok' }]
        },
        tabsByWorktree: {
          'ws-over': groups.map((group) => ({ id: group.activeTabId })),
          'ws-ok': [{ id: 'tab-ok' }]
        },
        terminalLayoutsByTabId: {}
      },
      new Set(['ws-over', 'ws-ok']),
      true
    )
    const viewCalls = calls.filter((call) => call.method === 'layout.reportView')
    const reported = new Set<string>()
    for (const call of viewCalls) {
      expect(new TextEncoder().encode(JSON.stringify(call.params)).byteLength).toBeLessThanOrEqual(
        PAIRED_REQUEST_PARAMS_MAX_BYTES
      )
      expect(call.params).toMatchObject({
        refresh: true,
        viewId: 'main',
        liveViewIds: ['main']
      })
      if (
        typeof call.params !== 'object' ||
        call.params === null ||
        !('activeGroupByWorkspace' in call.params) ||
        typeof call.params.activeGroupByWorkspace !== 'object' ||
        call.params.activeGroupByWorkspace === null
      ) {
        throw new Error('layout.reportView params missing activeGroupByWorkspace')
      }
      for (const key of Object.keys(call.params.activeGroupByWorkspace)) {
        reported.add(key)
      }
    }
    expect(reported.has('ws-ok')).toBe(true)
    expect(reported.has('ws-over')).toBe(false)
  })
})
