import { afterEach, expect, it } from 'vitest'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { runPluginHookChain } from '../../../../shared/plugins/workers/plugin-hook-chain'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { applyAgentLaunchPluginHook } from './spawn-agent-launch-plugin-hook'

afterEach(() => setPluginHookRunner(null))

it.each([
  ['orchestration', 'orchestration'],
  ['tab_bar_quick_launch', 'user'],
  ['cli', 'cli'],
  ['plugin', 'plugin'],
  ['automation', 'automation'],
  ['mobile', 'mobile'],
  ['unknown', 'unknown'],
  ['future-surface', 'unknown']
])('preserves the %s launch identity through plugin next()', async (source, expected) => {
  const observed: unknown[] = []
  setPluginHookRunner({
    wants: () => true,
    run: (event, payload) =>
      runPluginHookChain({
        event,
        payload,
        participants: ['editor', 'observer'],
        invoke: async (key, current) => {
          observed.push(current)
          return {
            decision: 'continue',
            payload:
              key === 'editor'
                ? {
                    launchSource: 'plugin',
                    dispatchId: 'different',
                    taskId: 'different',
                    env: { EXTRA: 'yes' }
                  }
                : current
          }
        },
        log: () => {},
        now: Date.now
      })
  })
  const workerDispatch = { dispatchId: 'ctx_worker', taskId: 'task_worker' }
  const args = {
    launchAgent: 'codex' as const,
    command: 'codex',
    env: { WSLENV: 'EXISTING/u' },
    launchSource: source,
    ...(source === 'orchestration' ? { workerDispatch } : {})
  }
  const result = await applyAgentLaunchPluginHook(args, undefined, 'user')
  const original = {
    agent: 'codex',
    command: 'codex',
    workspaceId: null,
    workspaceKind: null,
    launchSource: expected,
    ...(expected === 'orchestration' ? workerDispatch : {}),
    env: {}
  }
  expect(observed).toEqual([original, { ...original, env: { EXTRA: 'yes' } }])
  expect(result).toEqual({
    ...args,
    env: { EXTRA: 'yes', WSLENV: process.platform === 'win32' ? 'EXISTING/u:EXTRA' : 'EXISTING/u' }
  })
})

it('skips the launch hook when restoring a pane or resuming a provider session', async () => {
  setPluginHookRunner({
    wants: () => true,
    run: () => {
      throw new Error('unexpected launch hook for a restore')
    }
  })
  for (const restore of [
    { spawnIntent: 'automatic-restore' },
    { spawnIntent: 'user-resume' },
    { resumeOrigin: 'saved' },
    { resumeProviderSession: { id: 'conversation' } }
  ]) {
    const args = { launchAgent: 'codex' as const, command: 'codex', ...restore }
    expect(await applyAgentLaunchPluginHook(args, undefined)).toBe(args)
  }
})

it('applies a command edit to the agent that runs after successful setup', async () => {
  const sequence = createSequencedSetupAgentCommands({
    platform: 'posix',
    runnerScriptPath: '/workspace/setup.sh',
    startupCommand: 'codex'
  })
  setPluginHookRunner({
    wants: () => true,
    run: (event, payload) =>
      runPluginHookChain({
        event,
        payload,
        participants: ['editor'],
        invoke: async (_key, current) => {
          expect(current).toMatchObject({
            command: 'codex',
            env: {},
            launchSource: 'orchestration'
          })
          return { decision: 'continue', payload: { command: 'codex --model example' } }
        },
        log: () => {},
        now: Date.now
      })
  })
  const result = await applyAgentLaunchPluginHook(
    {
      launchSource: 'orchestration',
      launchAgent: 'codex',
      command: sequence.startupCommand,
      env: sequence.startupEnv
    },
    undefined
  )
  expect(result.command).toBe(sequence.startupCommand)
  expect(result.env).toEqual({
    ...sequence.startupEnv,
    ORCA_SEQUENCED_STARTUP_COMMAND: 'codex --model example'
  })
})
