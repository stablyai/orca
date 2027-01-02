import { afterEach, expect, it } from 'vitest'

import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'
import { noClientBrowserPages } from '../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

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
  const writtenPrompts: string[] = []
  let approved = true

  const runtime = {
    parts: {
      bots: { records: { list: () => [] } },
      host: {
        getRuntimeId: () => 'fixture-runtime',
        requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { codex: true } }) })
      },
      chatHost: { getStructuredAgentSessionCreateSupport: async () => ({ supported: true }) },
      catalog: {
        showTerminalWorkspaceLaunchScope: async () => {
          if (pauseBeforeSpawn) {
            paused.resolve()
            await resume.promise
          }
          return { id: workspaceId, path: '/fixture-worktree', connectionId: null }
        }
      },
      tabs: { callerTabLists: { holderOf: async () => undefined } },
      browser: noClientBrowserPages,
      chats: { teammateChatList: () => undefined },
      layout: {
        answerLayoutWrite: async <T>(run: () => Promise<T>): Promise<T & { frameSeq: number }> => ({
          ...(await run()),
          frameSeq: 1
        })
      },
      launches: {
        createTerminal: async (selector: string) => {
          terminals.push(selector)
          return { handle: terminalId }
        }
      },
      startupPrompts: {
        deliverStartupFollowup: async (
          _handle: string,
          followup: { prompt: string },
          options: { assertBeforePromptWrite?: () => void }
        ) => {
          if (pauseBeforePrompt) {
            paused.resolve()
            await resume.promise
          }
          options.assertBeforePromptWrite?.()
          writtenPrompts.push(followup.prompt)
          return true
        }
      }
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
      callRuntime: (...args) => callRuntime(...args).finally(settled.resolve),
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dismissPluginNotification: () => undefined,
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
    launch: (firstPrompt?: string) =>
      hostCall(
        plugin,
        'agent.launch',
        { workspaceId, agent: 'codex', ...(firstPrompt ? { prompt: firstPrompt } : {}) },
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
    writtenPrompts
  }
}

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
