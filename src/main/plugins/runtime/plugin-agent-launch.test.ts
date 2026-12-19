import { afterEach, expect, it } from 'vitest'

import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'

const plugin = 'test.launcher'
const workspaceId = 'fixture-worktree'
const terminalId = 'term_fixture'
const prompt = 'Summarize this workspace'

afterEach(() => clearPluginOpenedTerminals(plugin))

function launchFixture({ pauseBeforeSpawn = false, pauseBeforePrompt = false } = {}) {
  const controller = new AbortController()
  const paused = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const terminals: string[] = []
  const terminalOptions: unknown[] = []
  const launchParams: unknown[] = []
  const writtenPrompts: string[] = []
  let approved = true

  const runtime = {
    getRuntimeId: () => 'fixture-runtime',
    requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { codex: true } }) }),
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
    showTerminalWorkspaceLaunchScope: async () => {
      if (pauseBeforeSpawn) {
        paused.resolve()
        await resume.promise
      }
      return { id: workspaceId, path: '/fixture-worktree', connectionId: null }
    },
    createTerminal: async (selector: string, options?: unknown) => {
      terminals.push(selector)
      terminalOptions.push(options)
      return { handle: terminalId }
    },
    answerLayoutWrite: async <T>(run: () => Promise<T>): Promise<T & { frameSeq: number }> => ({
      ...(await run()),
      frameSeq: 1
    }),
    tabListHolderOf: async () => undefined,
    teammateChatList: () => undefined,
    bots: { list: () => [] },
    waitForFreshWorkerComposer: async () => {
      if (pauseBeforePrompt) {
        paused.resolve()
        await resume.promise
      }
      return { satisfied: true }
    },
    subscribeToTerminalData: () => () => {},
    readLaunchedAgentForeground: async () => 'agent',
    sendTerminalAgentPrompt: async (
      _handle: string,
      text: string,
      options: Parameters<OrcaRuntimeService['sendTerminalAgentPrompt']>[2]
    ) => {
      await options?.beforeWrite?.('fixture-pty')
      writtenPrompts.push(text)
      return { accepted: true }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the runtime methods reached by terminal launch.
  const callRuntime = pluginRuntimeRpc(
    runtime as unknown as OrcaRuntimeService,
    AGENT_LAUNCH_METHODS
  )
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: (...args) => {
        launchParams.push(args[1])
        return callRuntime(...args).finally(settled.resolve)
      },
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:launch'],
    services,
    audit: { record: async () => undefined },
    scope: {
      signal: controller.signal,
      assertActive() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  }))
  return {
    launch: (firstPrompt?: string, extra: Record<string, string> = {}) =>
      hostCall(
        plugin,
        'agent.launch',
        { workspaceId, agent: 'codex', ...(firstPrompt ? { prompt: firstPrompt } : {}), ...extra },
        'worker'
      ),
    revoke: () => {
      approved = false
    },
    abort: () => controller.abort(),
    paused: paused.promise,
    resume: resume.resolve,
    settled: settled.promise,
    terminals,
    terminalOptions,
    launchParams,
    writtenPrompts
  }
}

it.each([undefined, prompt])(
  'returns a legacy terminal handle under Chat preference (prompt %s)',
  async (firstPrompt) => {
    const fixture = launchFixture()
    await expect(fixture.launch(firstPrompt)).resolves.toEqual({ ok: true, value: { terminalId } })
    await fixture.settled
    expect(fixture.terminals).toEqual([`id:${workspaceId}`])
    expect(fixture.writtenPrompts).toEqual(firstPrompt ? [firstPrompt] : [])
  }
)

it.each(['abort', 'revoke'] as const)(
  'does not spawn after %s during workspace resolution',
  async (cancellation) => {
    const fixture = launchFixture({ pauseBeforeSpawn: true })
    const launch = fixture.launch()
    await fixture.paused
    fixture[cancellation]()
    fixture.resume()
    await expect(launch).resolves.toMatchObject({ ok: false })
    expect(fixture.terminals).toEqual([])
  }
)

it('withholds the prompt when approval is revoked while the composer opens', async () => {
  const fixture = launchFixture({ pauseBeforePrompt: true })
  await expect(fixture.launch(prompt)).resolves.toEqual({ ok: true, value: { terminalId } })
  await fixture.paused
  fixture.revoke()
  fixture.resume()
  await fixture.settled
  expect(fixture.writtenPrompts).toEqual([])
})

it('starts the agent on the model and effort the plugin names, as `orca agent launch` does', async () => {
  const fixture = launchFixture()
  await expect(fixture.launch(undefined, { model: 'gpt-5.5', effort: 'high' })).resolves.toEqual({
    ok: true,
    value: { terminalId }
  })
  await fixture.settled
  expect(fixture.launchParams).toEqual([
    expect.objectContaining({ sessionOptions: { model: 'gpt-5.5', effort: 'high' } })
  ])
  expect(fixture.terminalOptions).toEqual([
    expect.objectContaining({ launchPreferences: { model: 'gpt-5.5', effort: 'high' } })
  ])
})

it('passes no model preference when the plugin names none', async () => {
  const fixture = launchFixture()
  await expect(fixture.launch()).resolves.toEqual({ ok: true, value: { terminalId } })
  await fixture.settled
  expect(fixture.launchParams).toEqual([
    expect.not.objectContaining({ sessionOptions: expect.anything() })
  ])
  expect(fixture.terminalOptions).toEqual([
    expect.not.objectContaining({ launchPreferences: expect.anything() })
  ])
})

it.each([
  [{ effort: 'high' }, '--effort requires --model.'],
  [{ model: 'gpt-5.5', effort: 'turbo' }, 'does not support effort turbo']
])('refuses %o before starting anything', async (extra, message) => {
  const fixture = launchFixture()
  await expect(fixture.launch(undefined, extra)).resolves.toMatchObject({
    ok: false,
    code: 'invalid_params',
    error: expect.stringContaining(message)
  })
  expect(fixture.launchParams).toEqual([])
  expect(fixture.terminals).toEqual([])
})
