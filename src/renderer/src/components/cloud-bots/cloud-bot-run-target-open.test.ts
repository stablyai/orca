import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from '../../../../shared/cloud-bots/cloud-bots-run-wire-fixtures'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  page: vi.fn(),
  open: vi.fn(async (_runId: string, _workspace: unknown, _name: string) => true),
  error: vi.fn((_message: string) => undefined),
  info: vi.fn(
    (_message: string, _options?: { action?: { label: string; onClick: () => void } }) => undefined
  )
}))

vi.mock('sonner', () => ({ toast: { error: mocks.error, info: mocks.info } }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, options?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_m: string, name: string) => options?.[name] ?? '')
}))
vi.mock('./cloud-bots-call', () => ({
  cloudBotsCall: mocks.call,
  cloudBotsFailureCopy: () => 'Something went wrong.'
}))
vi.mock('./cloud-bot-page-open', () => ({ openCloudBotPage: mocks.page }))
vi.mock('./cloud-bot-workspace-open', () => ({ openCloudBotWorkspace: mocks.open }))

import { openCloudBotRunTarget } from './cloud-bot-run-target-open'

const base = RunDetail.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0])

function runWith(
  takeoverState: 'none' | 'fencing' | 'active',
  capabilities: RunDetail['me']['capabilities']
) {
  return {
    ...base,
    me: { capabilities },
    workspaces: base.workspaces.map((workspace) => ({ ...workspace, takeoverState }))
  }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockClear()
  }
})

describe('orca://cloud-bots/run in the app', () => {
  it('shows the run and opens a taken-over worktree only after one click, through the run view’s path', async () => {
    mocks.call.mockResolvedValue({ ok: true, value: runWith('active', ['inspect', 'operate']) })
    await openCloudBotRunTarget(base.runId, 'fix-retry-test')
    expect(mocks.call).toHaveBeenCalledWith('getRun', { runId: base.runId })
    expect(mocks.page).toHaveBeenCalledWith({ botId: base.botId, view: 'runs', runId: base.runId })
    // Nothing opens from the link alone: the toast's Open does it.
    expect(mocks.open).not.toHaveBeenCalled()
    const [message, options] = mocks.info.mock.calls[0] ?? []
    expect(message).toMatch(/^Open the workspace for .+\?$/)
    expect(options?.action?.label).toBe('Open workspace')
    options?.action?.onClick()
    expect(mocks.open).toHaveBeenCalledTimes(1)
    expect(mocks.open.mock.calls[0]?.[0]).toBe(base.runId)
  })

  it('never opens or takes over without operate and an active takeover', async () => {
    for (const [state, capabilities] of [
      ['none', ['inspect', 'operate']],
      ['fencing', ['inspect', 'operate']],
      ['active', ['inspect']]
    ] as const) {
      mocks.call.mockResolvedValue({ ok: true, value: runWith(state, [...capabilities]) })
      await openCloudBotRunTarget(base.runId, 'fix-retry-test')
    }
    expect(mocks.open).not.toHaveBeenCalled()
    expect(mocks.info).toHaveBeenCalledTimes(3)
    // Only the read: a link never sends a mutation.
    expect(mocks.call.mock.calls.every(([op]) => op === 'getRun')).toBe(true)
  })

  it('reads an unknown and an unauthorized run alike, and shows nothing', async () => {
    for (const code of ['not_found', 'capability_required']) {
      mocks.call.mockResolvedValue({
        ok: false,
        error: { code, status: code === 'not_found' ? 404 : 403 }
      })
      await openCloudBotRunTarget(base.runId, 'fix-retry-test')
    }
    expect(mocks.error.mock.calls).toEqual([
      ['This link isn’t valid. It may have been revoked.'],
      ['This link isn’t valid. It may have been revoked.']
    ])
    expect(mocks.page).not.toHaveBeenCalled()
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('without a task only shows the run', async () => {
    mocks.call.mockResolvedValue({ ok: true, value: runWith('active', ['operate']) })
    await openCloudBotRunTarget(base.runId, null)
    expect(mocks.page).toHaveBeenCalledTimes(1)
    expect(mocks.open).not.toHaveBeenCalled()
  })
})
