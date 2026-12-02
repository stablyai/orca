import { expect, it } from 'vitest'
import type { PreflightStatus } from '../../../../preload/api/preflight/preflight-api'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '../../../../shared/work-items/task-source-context'
import type { RuntimeProviderPreflightStatus } from './source-selection/task-source-provider-availability'
import {
  claimProviderPreflightForcedRefreshes,
  PROVIDER_PREFLIGHT_FORCE_COOLDOWN_MS,
  selectProviderPreflightRefreshTargets
} from './task-page-preflight-recheck'

type Args = Parameters<typeof selectProviderPreflightRefreshTargets>[0]

const ready: PreflightStatus = {
  git: { installed: true },
  gh: { installed: true, authenticated: true },
  glab: { installed: true, authenticated: true }
}
const signedOut: PreflightStatus = { ...ready, gh: { installed: true, authenticated: false } }
const localContext = context('local')
const runtimeHostId: TaskSourceContext['hostId'] = 'runtime:env-1'
const secondRuntimeHostId: TaskSourceContext['hostId'] = 'runtime:env-2'
const runtimeContext = context(runtimeHostId)

function context(hostId: string): TaskSourceContext {
  const value = normalizeTaskSourceContext({ provider: 'github', projectId: 'p', hostId })
  if (!value) {
    throw new Error('invalid task source context')
  }
  return value
}

function args(overrides: Partial<Args> = {}): Args {
  return {
    taskSource: 'github',
    contexts: [localContext],
    preflightStatus: ready,
    preflightStatusChecked: true,
    preflightStatusCurrent: true,
    preflightDescribesDesktop: true,
    desktopPreflightFailed: false,
    runtimePreflightStatusByHostId: new Map(),
    ...overrides
  }
}

function runtimeMap(
  status: PreflightStatus,
  checked = true
): ReadonlyMap<TaskSourceContext['hostId'], RuntimeProviderPreflightStatus> {
  return new Map([[runtimeHostId, { checked, status }]])
}

it('targets the desktop when gh is signed out for a desktop repo', () => {
  expect(selectProviderPreflightRefreshTargets(args({ preflightStatus: signedOut }))).toEqual({
    desktop: true,
    runtimeHostIds: []
  })
  expect(
    selectProviderPreflightRefreshTargets(
      args({ preflightStatus: { ...ready, gh: { installed: false, authenticated: false } } })
    )
  ).toEqual({ desktop: true, runtimeHostIds: [] })
})

it('uses glab for GitLab repos', () => {
  expect(
    selectProviderPreflightRefreshTargets(
      args({
        taskSource: 'gitlab',
        preflightStatus: {
          ...ready,
          glab: { installed: true, authenticated: false }
        }
      })
    )
  ).toEqual({ desktop: true, runtimeHostIds: [] })
})

it('targets a runtime host whose provider is stale', () => {
  expect(
    selectProviderPreflightRefreshTargets(
      args({
        contexts: [runtimeContext],
        runtimePreflightStatusByHostId: runtimeMap(signedOut)
      })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [runtimeHostId] })
})

it('targets both desktop and runtime when both are stale', () => {
  expect(
    selectProviderPreflightRefreshTargets(
      args({
        contexts: [localContext, runtimeContext],
        preflightStatus: signedOut,
        runtimePreflightStatusByHostId: runtimeMap(signedOut)
      })
    )
  ).toEqual({ desktop: true, runtimeHostIds: [runtimeHostId] })
})

it('treats a failed desktop request as stale and keeps runtime targets independent', () => {
  expect(
    selectProviderPreflightRefreshTargets(
      args({ desktopPreflightFailed: true, preflightStatus: null })
    )
  ).toEqual({ desktop: true, runtimeHostIds: [] })

  expect(
    selectProviderPreflightRefreshTargets(
      args({
        contexts: [localContext, runtimeContext],
        desktopPreflightFailed: true,
        preflightStatus: null,
        runtimePreflightStatusByHostId: runtimeMap(signedOut)
      })
    )
  ).toEqual({ desktop: true, runtimeHostIds: [runtimeHostId] })
})

it('does not force an unchecked runtime status', () => {
  expect(
    selectProviderPreflightRefreshTargets(
      args({
        contexts: [runtimeContext],
        runtimePreflightStatusByHostId: runtimeMap(signedOut, false)
      })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [] })
})

it('does not force a ready or irrelevant status', () => {
  expect(selectProviderPreflightRefreshTargets(args())).toEqual({
    desktop: false,
    runtimeHostIds: []
  })
  expect(
    selectProviderPreflightRefreshTargets(
      args({ preflightStatusCurrent: false, preflightStatus: signedOut })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [] })
  expect(
    selectProviderPreflightRefreshTargets(
      args({ preflightStatusChecked: false, preflightStatus: signedOut })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [] })
  expect(
    selectProviderPreflightRefreshTargets(
      args({ preflightDescribesDesktop: false, preflightStatus: signedOut })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [] })
  expect(
    selectProviderPreflightRefreshTargets(
      args({ taskSource: 'linear', preflightStatus: signedOut })
    )
  ).toEqual({ desktop: false, runtimeHostIds: [] })
})

it('forces each stale target once, even when its siblings finish at different times', () => {
  const attempts = new Map<string, number>()
  const both = { desktop: true, runtimeHostIds: [runtimeHostId, secondRuntimeHostId] }
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: both,
      attempts,
      attemptScope: 'ctx',
      now: 1_000
    })
  ).toEqual(both)

  // env-1 finishing first leaves env-2 unchecked: neither host may be forced again.
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: { desktop: true, runtimeHostIds: [runtimeHostId] },
      attempts,
      attemptScope: 'ctx',
      now: 2_000
    })
  ).toEqual({ desktop: false, runtimeHostIds: [] })
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: { desktop: false, runtimeHostIds: [secondRuntimeHostId] },
      attempts,
      attemptScope: 'ctx',
      now: 3_000
    })
  ).toEqual({ desktop: false, runtimeHostIds: [] })
})

it('lets a later open re-check after the cooldown so a sign-in is seen', () => {
  const attempts = new Map<string, number>()
  const target = { desktop: true, runtimeHostIds: [] }
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: target,
      attempts,
      attemptScope: 'ctx',
      now: 0
    })
  ).toEqual(target)
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: target,
      attempts,
      attemptScope: 'ctx',
      now: PROVIDER_PREFLIGHT_FORCE_COOLDOWN_MS - 1
    })
  ).toEqual({ desktop: false, runtimeHostIds: [] })
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: target,
      attempts,
      attemptScope: 'ctx',
      now: PROVIDER_PREFLIGHT_FORCE_COOLDOWN_MS
    })
  ).toEqual(target)
})

it('does not force a WSL desktop check that would wake a stopped distro', () => {
  expect(
    claimProviderPreflightForcedRefreshes({
      targets: { desktop: true, runtimeHostIds: [runtimeHostId] },
      attempts: new Map<string, number>(),
      attemptScope: 'wsl:Ubuntu',
      desktopIsWsl: true,
      now: 0
    })
  ).toEqual({ desktop: false, runtimeHostIds: [runtimeHostId] })
})
