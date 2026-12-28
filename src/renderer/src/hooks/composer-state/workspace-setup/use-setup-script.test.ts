// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HookCheckResult } from '#shared/rpc-contract/repo-rpc-results'
import type { Repo } from '#shared/repository/repo-types'
import { useSetupScript } from './use-setup-script'

const asked: {
  repoId: string
  answer: (setup: string) => Promise<void>
  fail: () => Promise<void>
  noHooks: () => Promise<void>
}[] = []

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', () => ({
  checkRuntimeHooks: (_hostId: string, repoId: string) =>
    new Promise<HookCheckResult>((resolve, reject) => {
      asked.push({
        repoId,
        fail: () => act(async () => reject(new Error('offline'))),
        noHooks: () =>
          act(async () =>
            resolve({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
          ),
        answer: (setup) =>
          act(async () =>
            resolve({
              status: 'ok',
              hasHooks: true,
              hooks: { scripts: { setup } },
              mayNeedUpdate: false
            })
          )
      })
    })
}))

const repos = ['a', 'b', 'own'].map((id): Repo => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  hookSettings: {
    mode: 'auto',
    setupRunPolicy: 'ask',
    commandSourcePolicy: 'run-both',
    scripts: { setup: id === 'own' ? 'own setup' : '', archive: '' }
  }
}))

function openSetup() {
  return renderHook(
    ({ repoId }) =>
      useSetupScript({
        repoId,
        selectedRepo: repos.find(({ id }) => id === repoId),
        executionHostId: 'local',
        runtimeEnvironmentId: null,
        support: 'supported',
        enabled: true,
        initialChoice: null,
        keepsChoice: false
      }),
    { initialProps: { repoId: 'a' } }
  )
}

beforeEach(() => {
  asked.length = 0
})

it("keeps the selected project's script and choice when another project's Create check answers late", async () => {
  const { result, rerender } = openSetup()
  void result.current.recheck(() => false)
  rerender({ repoId: 'b' })
  const [, createOnA, openB] = asked
  await openB!.answer('setup b')
  act(() => result.current.setDecision('skip'))

  await createOnA!.answer('setup a')

  expect(result.current.setupConfig?.command).toBe('setup b')
  expect(result.current.decision).toBe('skip')
  expect(result.current.needsRecheck).toBe(false)
})

it('asks again on a project whose answer is older than the last one of another project', async () => {
  const { result, rerender } = openSetup()
  await asked[0]!.answer('setup a')
  rerender({ repoId: 'b' })
  void result.current.recheck(() => false)
  rerender({ repoId: 'a' })
  expect(result.current.needsRecheck).toBe(false)

  await asked[2]!.answer('setup b')

  expect(result.current.needsRecheck).toBe(true)
})

it('does not let an older check replace the answer of a later one', async () => {
  const { result } = openSetup()
  void result.current.recheck(() => false)
  const [open, create] = asked
  await create!.answer('new setup')
  act(() => result.current.setDecision('run'))

  await open!.answer('old setup')

  expect(result.current.setupConfig?.command).toBe('new setup')
  expect(result.current.decision).toBe('run')
})

it.each(['fail', 'noHooks'] as const)(
  'asks again after a check without hooks (%s) once another project answered',
  async (outcome) => {
    const { result, rerender } = openSetup()
    void result.current.recheck(() => false)
    rerender({ repoId: 'b' })
    await asked[2]![outcome]()
    expect(result.current.needsRecheck).toBe(false)

    await asked[1]!.answer('setup a')

    expect(result.current.needsRecheck).toBe(true)
  }
)

it('keeps the choice for a script from the settings, but not for another script Create finds', async () => {
  const { result, rerender } = openSetup()
  void result.current.recheck(() => false)
  rerender({ repoId: 'own' })
  await asked[2]!.noHooks()
  act(() => result.current.setDecision('run'))

  await asked[1]!.answer('setup a')

  expect(result.current.decision).toBe('run')
  expect(result.current.needsRecheck).toBe(true)
  const recheck = result.current.recheck(() => false)
  await asked[3]!.answer('shared setup')
  expect(await recheck).toEqual({ resolvedSetupDecision: null, needsChoice: true })
})
