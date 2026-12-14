// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { BotSlackPostAs } from './BotSlackPostAs'
import { botSlackErrorMessage } from './bot-slack-copy'
import { useBotSlackSetup } from './use-bot-slack-setup'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let savedApi: unknown

const pairedAgent: Bot = stampBotHost('runtime:build-box', {
  id: 'agent-1',
  name: 'Release Helper',
  hostId: 'local',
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

const answered = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'build-box' } })

beforeEach(() => {
  savedApi = window.api
  useAppStore.setState({
    settings: { ...getDefaultSettings('/fixture'), machineName: 'MacBook Pro' }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.set(window, 'api', savedApi)
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('Slack refusal detail across desktop setup and post-as', () => {
  it('keeps Slack’s reason when a paired-host hand-off fails with slack_refused', async () => {
    const reason =
      'invalid_manifest: The display_name cannot be converted to a username: `slackbot`'
    Reflect.set(window, 'api', {
      runtimeEnvironments: {
        call: async ({ method }: { method: string }) => {
          if (method === 'status.get') {
            return createCompatibleRuntimeStatusResponse('build-box')
          }
          if (method === 'bots.slack.state') {
            return answered({ ok: true, value: { state: 'not_created' } })
          }
          if (method === 'bots.slack.handOff') {
            return answered({ ok: true, value: { code: 'handoff-1', expiresAt: 9_999_999 } })
          }
          return { ok: false, error: { code: 'runtime_error', message: method } }
        }
      },
      slackHandOff: {
        redeem: async () => ({ ok: false, error: 'slack_refused', detail: reason })
      }
    })

    let setup!: ReturnType<typeof useBotSlackSetup>
    function Harness() {
      setup = useBotSlackSetup(pairedAgent, undefined)
      return null
    }
    await act(async () => {
      root.render(<Harness />)
    })
    await act(async () => {
      await setup.handOff('T1')
    })

    expect(setup.step).toMatchObject({
      kind: 'failed',
      code: 'slack_refused',
      handOff: true,
      detail: reason
    })
    expect(setup.step.kind === 'failed' && botSlackErrorMessage(setup.step, 'build-box')).toBe(
      `Slack refused to set up the app: ${reason}`
    )
  })

  it('includes Slack’s reason in the toast when Post as fails with slack_refused', async () => {
    const reason = 'invalid_manifest: invalid scope'
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => '')
    Reflect.set(window, 'api', {
      runtimeEnvironments: {
        call: async ({ method }: { method: string }) => {
          if (method === 'status.get') {
            return createCompatibleRuntimeStatusResponse('build-box')
          }
          if (method === 'bots.slack.setPostAs') {
            return answered({ ok: false, error: 'slack_refused', detail: reason })
          }
          return { ok: false, error: { code: 'runtime_error', message: method } }
        }
      }
    })

    await act(async () => {
      root.render(
        <BotSlackPostAs
          bot={pairedAgent}
          slack={{
            state: 'installed',
            teamId: 'T1',
            appId: 'A1',
            botUserId: 'UB',
            installerUserId: 'U1',
            postAs: 'person',
            postAsPending: 'computer'
          }}
        />
      )
    })

    const approve = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Approve in Slack'
    )
    expect(approve).toBeDefined()
    await act(async () => {
      approve!.click()
    })

    expect(toastError).toHaveBeenCalledWith(`Slack refused to set up the app: ${reason}`)
  })

  it('shows the cloud reason or error code when bots.slack.state fails on connect', async () => {
    const otherHostReason =
      'This bot runs on another computer; change its Slack setup on that computer.'
    let failure: { ok: false; error: string; detail?: string } = {
      ok: false,
      error: 'other_host',
      detail: otherHostReason
    }
    Reflect.set(window, 'api', {
      runtimeEnvironments: {
        call: async ({ method }: { method: string }) => {
          if (method === 'status.get') {
            return createCompatibleRuntimeStatusResponse('build-box')
          }
          if (method === 'bots.slack.state') {
            return answered(failure)
          }
          return { ok: false, error: { code: 'runtime_error', message: method } }
        }
      }
    })

    let setup!: ReturnType<typeof useBotSlackSetup>
    function Harness() {
      setup = useBotSlackSetup(pairedAgent, undefined)
      return null
    }
    await act(async () => {
      root.render(<Harness />)
    })

    expect(setup.step).toMatchObject({
      kind: 'failed',
      code: 'other_host',
      detail: otherHostReason
    })
    expect(setup.step.kind === 'failed' && botSlackErrorMessage(setup.step, 'build-box')).toBe(
      otherHostReason
    )

    failure = { ok: false, error: 'host_key_mismatch' }
    await act(async () => {
      await setup.retry()
    })

    expect(setup.step).toMatchObject({ kind: 'failed', code: 'host_key_mismatch' })
    expect(setup.step.kind === 'failed' && botSlackErrorMessage(setup.step, 'build-box')).toBe(
      'Something went wrong. Try again. (host_key_mismatch)'
    )
  })
})
