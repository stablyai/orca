import { afterEach, expect, it } from 'vitest'

import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { decideAgentLaunchMode } from '../../agent-launch/agent-launch-mode'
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

function launchFixture({
  pauseBeforeSpawn = false,
  pauseBeforePrompt = false,
  answer
}: { pauseBeforeSpawn?: boolean; pauseBeforePrompt?: boolean; answer?: unknown } = {}) {
  const controller = new AbortController()
  const paused = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const terminals: string[] = []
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
    createTerminal: async (selector: string) => {
      terminals.push(selector)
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
  const dispatch = pluginRuntimeRpc(runtime as unknown as OrcaRuntimeService, AGENT_LAUNCH_METHODS)
  const launchParams: unknown[] = []
  const promptDeliveries: unknown[] = []
  const callRuntime = answer
    ? (...args: Parameters<typeof dispatch>) => {
        launchParams.push(args[1])
        const params = args[1]
        if (
          params &&
          typeof params === 'object' &&
          'prompt' in params &&
          params.prompt &&
          typeof params.prompt === 'object'
        ) {
          promptDeliveries.push(params.prompt)
        }
        return Promise.resolve(answer).finally(settled.resolve)
      }
    : dispatch
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: (...args) => callRuntime(...args).finally(settled.resolve),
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
    launch: (firstPrompt?: string, followDefaultSurface?: boolean) =>
      hostCall(
        plugin,
        'agent.launch',
        {
          workspaceId,
          agent: 'codex',
          ...(firstPrompt ? { prompt: firstPrompt } : {}),
          ...(followDefaultSurface ? { followDefaultSurface: true } : {})
        },
        'worker'
      ),
    revoke: () => {
      approved = false
    },
    abort: () => controller.abort(),
    paused: paused.promise,
    resume: resume.resolve,
    settled: settled.promise,
    launchParams,
    promptDeliveries,
    terminals,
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

it('follows the Chat tab default in opt-in mode and reports a structured chat session', async () => {
  expect(
    decideAgentLaunchMode({
      placement: { agent: 'codex' },
      settings: { nativeChatProviders: { codex: true } }
    }).mode
  ).toBe('structured')
  const fixture = launchFixture({
    answer: {
      outcome: { kind: 'structured', sessionId: 'sess-1', handle: 'agent-session:sess-1' },
      worktreeId: workspaceId,
      receipt: {
        mode: 'structured',
        preferred: 'structured',
        reason: 'user_default',
        detail:
          'Started a structured chat session, the default for new agent tabs in your settings.'
      },
      prompt: { delivery: 'submit', outcome: 'journaled', messageId: 'msg-1' }
    }
  })
  await expect(fixture.launch(prompt, true)).resolves.toEqual({
    ok: true,
    value: {
      terminalId: 'agent-session:sess-1',
      sessionKind: 'chat',
      sessionId: 'sess-1',
      receipt: {
        mode: 'structured',
        preferred: 'structured',
        reason: 'user_default',
        detail:
          'Started a structured chat session, the default for new agent tabs in your settings.'
      }
    }
  })
  expect(fixture.launchParams[0]).toMatchObject({
    prompt: { text: prompt, delivery: 'submit' }
  })
  expect(fixture.promptDeliveries).toEqual([{ text: prompt, delivery: 'submit' }])
  expect(fixture.launchParams[0]).not.toHaveProperty('surface')
})

it('keeps a terminal launch under the CLI tab default in opt-in mode', async () => {
  expect(
    decideAgentLaunchMode({
      placement: { agent: 'codex' },
      settings: { nativeChatProviders: { codex: false } }
    }).mode
  ).toBe('terminal')
  const fixture = launchFixture({
    answer: {
      outcome: { kind: 'terminal', handle: terminalId },
      worktreeId: workspaceId,
      receipt: {
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default',
        detail: 'Started a terminal agent, the default for new agent tabs in your settings.'
      },
      prompt: { delivery: 'submit', outcome: 'handed-to-terminal' }
    }
  })
  await expect(fixture.launch(prompt, true)).resolves.toEqual({
    ok: true,
    value: {
      terminalId,
      sessionKind: 'terminal',
      receipt: {
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default',
        detail: 'Started a terminal agent, the default for new agent tabs in your settings.'
      }
    }
  })
  expect(fixture.launchParams[0]).toMatchObject({
    prompt: { text: prompt, delivery: 'submit' }
  })
  expect(fixture.promptDeliveries).toEqual([{ text: prompt, delivery: 'submit' }])
  expect(fixture.launchParams[0]).not.toHaveProperty('surface')
})
