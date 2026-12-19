import { describe, expect, it, vi } from 'vitest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { createPluginHookRunner } from './plugin-hook-participants'

const TOOL_PAYLOAD = {
  agent: 'claude',
  workspaceId: 'wt-1',
  tool: 'Bash',
  input: { command: 'ls' }
}

function hookPlugin(
  id: string,
  options: { onError?: 'pass' | 'deny'; contentHash?: string } = {}
): ValidDiscoveredPlugin {
  return {
    pluginKey: `samples.${id}`,
    rootDir: `/tmp/samples-${id}`,
    isDev: false,
    manifest: testPluginManifest({
      id,
      main: 'dist/worker.js',
      execution: 'trusted-worker',
      engines: { orca: '>=1.4.248' },
      contributes: {
        hooks: [
          {
            event: 'agent.tool.before',
            ...(options.onError ? { onError: options.onError } : {})
          }
        ]
      }
    }),
    consentFingerprint: `consent-${id}`,
    contentHash: options.contentHash ?? `hash-${id}-v1`
  }
}

function workerStub(runHook: PluginWorkerHandle['runHook']): PluginWorkerHandle {
  return {
    commands: [],
    invokeCommand: async () => undefined,
    deliverEvent: () => undefined,
    requestFromPanel: async () => undefined,
    runHook,
    notifyDataChanged: () => undefined,
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => undefined,
    kill: () => undefined,
    onExit: () => undefined
  }
}

describe('createPluginHookRunner', () => {
  it.each([
    {
      name: 'plugin system disabled',
      mutate: (state: { enabled: boolean; list: ValidDiscoveredPlugin[] }) => {
        state.enabled = false
      }
    },
    {
      name: 'later plugin removed',
      mutate: (state: { enabled: boolean; list: ValidDiscoveredPlugin[] }) => {
        state.list = [state.list[0]]
      }
    },
    {
      name: 'later plugin updated to a new revision',
      mutate: (state: { enabled: boolean; list: ValidDiscoveredPlugin[] }) => {
        state.list = [
          state.list[0],
          hookPlugin('second', { onError: 'deny', contentHash: 'hash-second-v2' })
        ]
      }
    }
  ])('skips a later participant without starting its worker when $name', async ({ mutate }) => {
    const first = hookPlugin('first')
    const second = hookPlugin('second', { onError: 'deny' })
    const state = { enabled: true, list: [first, second] }
    const started: string[] = []
    const secondRunHook = vi.fn(async () => ({ decision: 'continue', payload: TOOL_PAYLOAD }))
    const runner = createPluginHookRunner({
      isEnabled: () => state.enabled,
      plugins: () => state.list,
      isRuntimeApproved: () => true,
      ensureWorker: async (plugin) => {
        started.push(plugin.pluginKey)
        if (plugin.pluginKey === first.pluginKey) {
          return workerStub(async (_event, payload) => {
            mutate(state)
            return { decision: 'continue', payload }
          })
        }
        return workerStub(secondRunHook)
      },
      logWarning: () => () => undefined
    })

    const outcome = await runner.run('agent.tool.before', TOOL_PAYLOAD)
    expect(outcome).toEqual({ kind: 'continue', payload: TOOL_PAYLOAD })
    expect(started).toEqual([first.pluginKey])
    expect(secondRunHook).not.toHaveBeenCalled()
  })

  it('treats worker rejection from a removed fail-closed plugin as gone, while still denying real failures', async () => {
    const guard = hookPlugin('guard', { onError: 'deny' })
    let list: ValidDiscoveredPlugin[] = [guard]
    const runner = createPluginHookRunner({
      isEnabled: () => true,
      plugins: () => list,
      isRuntimeApproved: () => true,
      ensureWorker: async () =>
        workerStub(async () => {
          list = []
          throw new Error('worker stopped')
        }),
      logWarning: () => () => undefined
    })

    expect(await runner.run('agent.tool.before', TOOL_PAYLOAD)).toEqual({
      kind: 'continue',
      payload: TOOL_PAYLOAD
    })

    const stillActive = hookPlugin('guard', { onError: 'deny' })
    const failingRunner = createPluginHookRunner({
      isEnabled: () => true,
      plugins: () => [stillActive],
      isRuntimeApproved: () => true,
      ensureWorker: async () =>
        workerStub(async () => {
          throw new Error('handler crashed')
        }),
      logWarning: () => () => undefined
    })

    const denied = await failingRunner.run('agent.tool.before', TOOL_PAYLOAD)
    expect(denied.kind).toBe('deny')
    if (denied.kind === 'deny') {
      expect(denied.pluginKey).toBe(stillActive.pluginKey)
      expect(denied.reason).toContain('handler crashed')
    }
  })

  it('treats ensureWorker failure after a fail-closed plugin is removed as gone', async () => {
    const guard = hookPlugin('guard', { onError: 'deny' })
    let list: ValidDiscoveredPlugin[] = [guard]
    const runner = createPluginHookRunner({
      isEnabled: () => true,
      plugins: () => list,
      isRuntimeApproved: () => true,
      ensureWorker: async () => {
        list = []
        throw new Error('ENOENT: plugin directory removed')
      },
      logWarning: () => () => undefined
    })

    expect(await runner.run('agent.tool.before', TOOL_PAYLOAD)).toEqual({
      kind: 'continue',
      payload: TOOL_PAYLOAD
    })
  })
})
