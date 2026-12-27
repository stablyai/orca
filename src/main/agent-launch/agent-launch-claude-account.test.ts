import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { computeAgentLaunchFingerprint } from '#shared/agent-launch/contracts/agent-launch-operation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { launchAgentOnHost } from '../runtime/rpc/methods/agent-launch/agent-launch'
import { startWorker } from '../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { resolveUnlaunchedIntent } from '../runtime/rpc/methods/agent-launch/agent-launch-intent-resolution'
import {
  assertClaudeLaunchAccountAdmissible,
  assertClaudeLaunchAccountUsable,
  CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL
} from './agent-launch-claude-account'

describe('assertClaudeLaunchAccountAdmissible', () => {
  it('leaves a launch without --account alone, whatever its agent or mode', () => {
    expect(() => assertClaudeLaunchAccountAdmissible({ agent: 'codex' }, 'terminal')).not.toThrow()
    expect(() => assertClaudeLaunchAccountAdmissible({ agent: 'claude' }, 'terminal')).not.toThrow()
  })

  it('refuses --account for an agent other than Claude', () => {
    expect(() =>
      assertClaudeLaunchAccountAdmissible({ agent: 'codex', claudeAccountId: 'work' }, 'structured')
    ).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
  })

  it('refuses --account for a terminal launch, which would follow the host selection', () => {
    expect(() =>
      assertClaudeLaunchAccountAdmissible({ agent: 'claude', claudeAccountId: 'work' }, 'terminal')
    ).toThrow(expect.objectContaining({ code: 'capability_unsupported' }))
    expect(() =>
      assertClaudeLaunchAccountAdmissible(
        { agent: 'claude', claudeAccountId: 'work' },
        'structured'
      )
    ).not.toThrow()
  })
})

it('refuses --account on a host that does not manage Claude accounts', () => {
  expect(() => assertClaudeLaunchAccountUsable('work', null)).toThrow(
    expect.objectContaining({ code: 'capability_unsupported' })
  )
})

it('refuses --account before creating a worktree where no chat can start', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolving a create-worktree launch reads only settings and chat support.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { claude: true } }) }),
    // The same repo id can exist on two hosts; only the one the create names can't chat.
    getStructuredAgentSessionCreateSupport: async (place: unknown) =>
      isDeepStrictEqual(place, { repo: { selector: 'id:repo-1', hostId: 'ssh:box' } })
        ? { supported: false, reason: 'remote' }
        : { supported: true }
  } as unknown as OrcaRuntimeService
  const launch = {
    agent: 'claude' as const,
    target: {
      kind: 'create-worktree' as const,
      create: { repo: 'id:repo-1', repoHostId: 'ssh:box' as const, name: 'fix' }
    }
  }
  await expect(
    resolveUnlaunchedIntent({ ...launch, claudeAccountId: 'work' }, runtime, null)
  ).rejects.toThrow(CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL)
  const local = { ...launch.target, create: { repo: 'id:repo-1', name: 'fix' } }
  const inFolder = { ...launch, target: local, claudeAccountId: 'work', cwd: 'packages/app' }
  await expect(resolveUnlaunchedIntent(inFolder, runtime, null)).rejects.toThrow(
    CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL
  )
  // The worktree's own root, spelled out, is where every chat starts: only the missing router refuses it.
  const chat = { ...inFolder, surface: 'chat' as const }
  await expect(resolveUnlaunchedIntent(chat, runtime, null)).rejects.toThrow(
    CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL
  )
  for (const atRoot of [
    { ...chat, cwd: '.' },
    { ...inFolder, cwd: '.' }
  ]) {
    await expect(resolveUnlaunchedIntent(atRoot, runtime, null)).rejects.toThrow(
      'does not manage Claude accounts'
    )
  }
  // Each names a folder other than the root on one platform: `packages` on Windows, `.\` elsewhere.
  for (const cwd of ['packages\\app/..', '.\\']) {
    await expect(resolveUnlaunchedIntent({ ...chat, cwd }, runtime, null)).rejects.toThrow(
      CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL
    )
  }
  // Without an account the launch still falls back to a terminal once its worktree exists.
  expect((await resolveUnlaunchedIntent(launch, runtime, null)).decidedMode.mode).toBe('structured')
})

it('lets only the owner choose the account a launch or a worker runs on', async () => {
  const reached = new Error('past the caller check')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: any use of the runtime ends the call here.
  const runtime = new Proxy(
    {},
    {
      get: () => {
        throw reached
      }
    }
  ) as OrcaRuntimeService
  const target = { kind: 'existing' as const, worktree: 'id:repo::/w' }
  const launch = (account: object, caller: object) =>
    launchAgentOnHost({ agent: 'claude', target, ...account }, { runtime, ...caller })
  const worker = (account: object, caller: object) =>
    startWorker(
      { from: 'term_1', agent: 'claude', task: 'task_1', ...account },
      { runtime, ...caller }
    )
  const teammate = {
    callerScope: {
      kind: 'bot-share' as const,
      botId: 'bot-1',
      accountId: 'teammate',
      workspaceTier: true as const
    }
  }
  const refused = { code: 'invalid_argument', message: expect.stringContaining("bot's owner") }
  await expect(launch({ claudeAccountId: 'work' }, teammate)).rejects.toMatchObject(refused)
  await expect(worker({ account: 'work' }, teammate)).rejects.toMatchObject(refused)
  // Their other launches, and the owner's, go on.
  await expect(launch({}, teammate)).rejects.toBe(reached)
  await expect(worker({}, teammate)).rejects.toBe(reached)
  await expect(launch({ claudeAccountId: 'work' }, {})).rejects.toBe(reached)
  await expect(worker({ account: 'work' }, {})).rejects.toBe(reached)
})

it('never replays a launch for a retry that names another account, or none', () => {
  const launch = { agent: 'claude', target: { kind: 'existing' as const, worktree: 'id:repo::/w' } }
  const work = computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'work' })
  expect(computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'personal' })).not.toBe(work)
  expect(computeAgentLaunchFingerprint(launch)).not.toBe(work)
  expect(computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'work' })).toBe(work)
})
