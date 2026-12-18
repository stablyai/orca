// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorBotSlackStateResponse } from '../../../../../shared/connector-bot-slack-contract'
import { forgetOpenedSlackPages } from './slack-opened-pages'
import { useBotSlackSetup } from './use-bot-slack-setup'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let savedApi: unknown

function createAgent(id: string): Bot {
  return stampBotHost(LOCAL_EXECUTION_HOST_ID, {
    id,
    name: 'Release Helper',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'release',
    folderWorkspaceId: 'fw-release',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  })
}

const authorizeUrl =
  'https://slack.com/oauth/v2/authorize?client_id=1&state=setup-123&redirect_uri=https%3A%2F%2Fconnector.example%2Fslack%2Foauth%2Fcallback'

function installSlackRuntimeMock(readState: () => ConnectorBotSlackStateResponse) {
  let stateCalls = 0
  Reflect.set(window, 'api', {
    shell: { openUrl: vi.fn() },
    runtime: {
      call: async ({ method }: { method: string }) => {
        if (method === 'bots.list') {
          return { ok: true, result: { bots: [] } }
        }
        if (method === 'bots.slack.state') {
          stateCalls += 1
          return { ok: true, result: { ok: true, value: readState() } }
        }
        if (method === 'bots.slack.setUpApp') {
          return {
            ok: true,
            result: {
              ok: true,
              value: {
                appId: 'A1',
                teamId: 'T1',
                authorizeUrl,
                expiresAt: Date.now() + 600_000
              }
            }
          }
        }
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    }
  })
  return { getStateCalls: () => stateCalls }
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-03T12:00:00Z'))
  savedApi = window.api
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.set(window, 'api', savedApi)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Slack setup approval polling under React Compiler', () => {
  it('moves from waiting to installed and stops polling with the same agent object', async () => {
    const agent = createAgent('slack-wait-installed')
    let slackState: ConnectorBotSlackStateResponse = {
      state: 'created',
      teamId: 'T1',
      appId: 'A1'
    }
    const runtime = installSlackRuntimeMock(() => slackState)

    let setup!: ReturnType<typeof useBotSlackSetup>
    function Harness() {
      setup = useBotSlackSetup(agent, 'T1')
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
      })
      expect(setup.step).toEqual({
        kind: 'prepare',
        teamId: 'T1',
        update: false,
        handOff: undefined
      })

      await act(async () => {
        await setup.setUp('T1')
      })
      expect(setup.step.kind).toBe('waiting')

      slackState = {
        state: 'installed',
        teamId: 'T1',
        appId: 'A1',
        botUserId: 'UB1',
        installerUserId: 'U1',
        installerName: 'Alex'
      }

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100)
      })
      expect(setup.step).toEqual({
        kind: 'installed',
        teamId: 'T1',
        setupState: 'setup-123'
      })

      const callsAfterInstalled = runtime.getStateCalls()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      expect(runtime.getStateCalls()).toBe(callsAfterInstalled)
    } finally {
      forgetOpenedSlackPages(agent)
    }
  })

  it('moves from waiting to other-user and stops polling with the same agent object', async () => {
    const agent = createAgent('slack-wait-other-user')
    let slackState: ConnectorBotSlackStateResponse = {
      state: 'created',
      teamId: 'T1',
      appId: 'A1'
    }
    const runtime = installSlackRuntimeMock(() => slackState)

    let setup!: ReturnType<typeof useBotSlackSetup>
    function Harness() {
      setup = useBotSlackSetup(agent, 'T1')
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
      })
      await act(async () => {
        await setup.setUp('T1')
      })
      expect(setup.step.kind).toBe('waiting')

      slackState = {
        state: 'created',
        teamId: 'T1',
        appId: 'A1',
        oauthFailure: 'other_user'
      }

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100)
      })
      expect(setup.step).toEqual({
        kind: 'other-user',
        teamId: 'T1'
      })

      const callsAfterOtherUser = runtime.getStateCalls()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      expect(runtime.getStateCalls()).toBe(callsAfterOtherUser)
    } finally {
      forgetOpenedSlackPages(agent)
    }
  })
})
