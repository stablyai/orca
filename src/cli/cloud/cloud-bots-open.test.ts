// `orca cloud bots open` at the handler, with an injected openUrl: it resolves the worktree, hands
// it to the app only for an operate holder with an active takeover, and never mutates anything.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  createFakeCloudBotsGateway,
  gatewayFixtures
} from '../../shared/cloud-bots-gateway/cloud-bots-gateway-fake.test-fixture'
import { RUN } from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { nodeCloudCredentialFs } from './cloud-credentials'
import { createCloudBotsOpenHandler } from './cloud-bots-open'
import type { CloudHandlerDeps } from './cloud-operations'

let home: string
let logs: string[]

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-cloud-bots-open-'))
  logs = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function runWith(changes: {
  takeoverState?: string
  capabilities?: string[]
  workspaces?: number
  writer?: string
}) {
  const detail = gatewayFixtures.runDetail()
  const takeoverState = changes.takeoverState ?? 'active'
  const workspace = {
    ...detail.workspaces[0]!,
    takeoverState,
    // The fake's /v1/me is user_requester: by default the active takeover is the caller's own.
    writer:
      takeoverState === 'active'
        ? { holder: 'human', userId: changes.writer ?? 'user_requester', generation: 2 }
        : { holder: 'bot', userId: null, generation: 1 }
  }
  const workspaces = Array.from({ length: changes.workspaces ?? 1 }, (_, i) =>
    i === 0
      ? workspace
      : { ...workspace, taskKey: `task-${i}`, workspaceId: `cbw_${String(i).repeat(24)}` }
  )
  return {
    ...detail,
    workspaces,
    me: { capabilities: changes.capabilities ?? ['inspect', 'operate'] }
  }
}

async function open(
  run: unknown,
  flags: Record<string, string | boolean>,
  env: Record<string, string> = {
    ORCA_CLOUD_TOKEN: 'orca_sk_test',
    ORCA_CLOUD_API_URL: 'https://cloud.test'
  }
) {
  const gateway = createFakeCloudBotsGateway({
    answers: {
      [`GET /v1/team/cloud-bots/runs/${RUN}`]: { body: run },
      ...(flags['me-down'] ? { 'GET /v1/me': { status: 503, body: { error: 'unavailable' } } } : {})
    }
  })
  const opened: string[] = []
  const deps: CloudHandlerDeps = {
    env,
    fetch: (input, init) => gateway.fetch(input, init),
    fs: nodeCloudCredentialFs,
    home,
    now: () => 0,
    sleep: async () => undefined,
    readStdin: async () => null,
    openUrl: (url) => void opened.push(url)
  }
  let error: RuntimeClientError | null = null
  try {
    await createCloudBotsOpenHandler(() => deps)({
      flags: new Map(Object.entries({ run: RUN, ...flags }).filter(([key]) => key !== 'me-down')),
      json: true,
      cwd: home,
      get client(): never {
        throw new Error('no runtime client')
      }
    })
  } catch (caught) {
    if (!(caught instanceof RuntimeClientError)) {
      throw caught
    }
    error = caught
  }
  return {
    opened,
    error,
    calls: gateway.calls,
    result: error ? null : JSON.parse(logs.at(-1) ?? 'null')
  }
}

describe('orca cloud bots open', () => {
  it('hands a taken-over worktree to the app with the run link', async () => {
    const { opened, result, calls } = await open(runWith({}), {})
    expect(opened).toEqual([`orca://cloud-bots/run?id=${RUN}&task=fix-retry-test`])
    expect(result.result).toMatchObject({
      runId: RUN,
      taskKey: 'fix-retry-test',
      branch: `orca-bot-wip/${RUN}/fix-retry-test`,
      canOpen: true,
      launched: true
    })
    expect(calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('prints the link with --no-launch, and inside an Orca Cloud workspace', async () => {
    expect((await open(runWith({}), { 'no-launch': true })).opened).toEqual([])
    const inVm = await open(
      runWith({}),
      {},
      {
        ORCA_CLOUD_TOKEN: 'orca_ws_test',
        ORCA_CLOUD_API_URL: 'https://cloud.test',
        ORCA_CLOUD_WORKSPACE_ID: 'sbx_self'
      }
    )
    expect(inVm.opened).toEqual([])
  })

  it('never opens without an active takeover or operate, and says what to do', async () => {
    const none = await open(runWith({ takeoverState: 'none' }), {})
    expect(none.error?.code).toBe('cloud_bots_takeover_required')
    const fencing = await open(runWith({ takeoverState: 'fencing' }), {})
    expect(fencing.error?.code).toBe('cloud_bots_takeover_pending')
    const reader = await open(runWith({ capabilities: ['inspect'] }), {})
    expect(reader.error?.code).toBe('cloud_forbidden')
    for (const attempt of [none, fencing, reader]) {
      expect(attempt.opened).toEqual([])
      expect(attempt.calls.every((call) => call.method === 'GET')).toBe(true)
    }
  })

  it('never hands over a teammate’s takeover, nor when it can’t tell who the caller is', async () => {
    const theirs = await open(runWith({ writer: 'user_teammate' }), {})
    expect(theirs.error?.code).toBe('cloud_bots_takeover_required')
    expect(theirs.error?.message).toContain('Someone else')
    expect(theirs.opened).toEqual([])
    const unknown = await open(runWith({}), { 'me-down': true })
    expect(unknown.error?.code).toBe('cloud_unreachable')
    expect(unknown.opened).toEqual([])
  })

  it('asks for --task when a run has several worktrees, and refuses an unknown or malformed one', async () => {
    expect((await open(runWith({ workspaces: 2 }), {})).error?.code).toBe('selector_ambiguous')
    expect((await open(runWith({ workspaces: 2 }), { task: 'task-1' })).opened).toEqual([
      `orca://cloud-bots/run?id=${RUN}&task=task-1`
    ])
    expect((await open(runWith({}), { task: 'nope' })).error?.code).toBe('cloud_not_found')
    const malformed = await open(runWith({}), { task: 'Bad Task' })
    expect(malformed.error?.code).toBe('invalid_argument')
    expect(malformed.calls).toEqual([])
  })
})
