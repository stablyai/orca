// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { clearRuntimeCompatibilityCache } from '../../rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import {
  executeBundledSkillsOnTarget,
  planBundledSkillsOnTarget
} from './runtime-bundled-skills-client'

const SERVER = { kind: 'environment', environmentId: 'server' } as const

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
})

/** A new object each time, as every machine with the same skills would answer. */
function identicalPlan(): BundledSkillPlan {
  return {
    scope: 'global',
    homeDirectory: '/home/dev',
    planDigest: 'a'.repeat(64),
    skills: [{ name: 'orca-cli', digest: 'b'.repeat(64), ops: [] }]
  }
}

it('never runs a plan on the machine that replaced the one it came from', async () => {
  const host = { runs: 0 }
  const ok = (result: unknown) => ({ id: 'rpc', ok: true, result, _meta: { runtimeId: 'host' } })
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) => {
        if (method === 'skills.planBundledOrca') {
          return ok(identicalPlan())
        }
        if (method === 'skills.executeBundledOrca') {
          host.runs += 1
          return ok({ scope: 'global', skills: [] })
        }
        return createCompatibleRuntimeStatusResponse('host')
      }
    }
  })
  const plan = async (): Promise<BundledSkillPlan> => {
    const planned = await planBundledSkillsOnTarget(SERVER, {})
    if (planned.kind !== 'plan') {
      throw new Error(planned.reason)
    }
    return planned.plan
  }

  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 1 }])
  const reviewed = await plan()
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 2 }])
  const fresh = await plan()
  expect(fresh).toEqual(reviewed)
  expect(fresh).not.toBe(reviewed)

  await expect(executeBundledSkillsOnTarget(SERVER, reviewed, {})).rejects.toThrow(
    'Runtime environment pairing changed'
  )
  expect(host.runs).toBe(0)

  await executeBundledSkillsOnTarget(SERVER, fresh, {})
  expect(host.runs).toBe(1)
})
