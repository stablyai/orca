// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { useAppStore } from '@/store/index'
// updateRepo loads this on first use, which can outlast waitFor on a busy CI machine.
import '@/store/repos/repo-deferred-actions'
import { useSetupAgentStartupPolicy } from './use-setup-agent-startup-policy'

afterEach(() => vi.unstubAllGlobals())

it('ends on the last pick when the choice is flipped faster than it saves', async () => {
  const repo: Repo = { id: 'r', path: '/r', displayName: 'r', badgeColor: '#666', addedAt: 1 }
  const answers: (() => void)[] = []
  let saved: Repo = repo
  vi.stubGlobal('api', {
    repos: {
      update: ({ updates }: { updates: Partial<Repo> }) =>
        new Promise<Repo>((resolve) => {
          answers.push(() => resolve((saved = { ...saved, ...updates })))
        })
    }
  })
  useAppStore.setState({ repos: [repo] })
  const { result } = renderHook(() =>
    useSetupAgentStartupPolicy({
      repoId: 'r',
      selectedRepo: useAppStore((state) => state.repos[0])
    })
  )

  act(() => result.current.changePolicy('wait-for-setup'))
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  act(() => result.current.changePolicy('start-immediately'))
  act(() => result.current.changePolicy('wait-for-setup'))
  while (answers.length > 0) {
    await act(async () => answers.shift()?.())
  }

  expect(saved.hookSettings?.setupAgentStartupPolicy).toBe('wait-for-setup')
  expect(result.current.policy).toBe('wait-for-setup')
})

const row = (setup: string, executionHostId: Repo['executionHostId']): Repo => ({
  id: 'r',
  path: '/r',
  displayName: 'r',
  badgeColor: '#666',
  addedAt: 1,
  executionHostId,
  hookSettings: { mode: 'auto', scripts: { setup, archive: '' } }
})

it("never writes a project's Wait choice, or its script, to the copy on another computer", async () => {
  const local = row('echo local', 'local')
  const server = row('echo server', 'runtime:env')
  const writes: unknown[] = []
  const save = async (write: { updates: Partial<Repo> }) => {
    writes.push(write)
    return { ...local, ...write.updates }
  }
  vi.stubGlobal('api', { repos: { update: save }, runtimeEnvironments: { call: save } })
  useAppStore.setState({ repos: [server, local] })
  const { result } = renderHook(() =>
    useSetupAgentStartupPolicy({
      repoId: 'r',
      selectedRepo: useAppStore((state) => state.repos[1])
    })
  )

  act(() => result.current.changePolicy('wait-for-setup'))
  await act(async () => expect(await result.current.savePolicy()).toBe(true))

  expect(writes).toMatchObject([
    {
      repoId: 'r',
      hostId: 'local',
      updates: {
        hookSettings: {
          setupAgentStartupPolicy: 'wait-for-setup',
          scripts: { setup: 'echo local' }
        }
      }
    }
  ])
  expect(useAppStore.getState().repos[0]).toBe(server)
})

it('stops the Create a choice was refused under, and never saves that choice later', async () => {
  const update = vi.fn().mockResolvedValue(null).mockRejectedValueOnce(new Error('refused'))
  vi.stubGlobal('api', { repos: { update } })
  useAppStore.setState({ repos: [row('', 'local')] })
  const { result } = renderHook(() =>
    useSetupAgentStartupPolicy({
      repoId: 'r',
      selectedRepo: useAppStore((state) => state.repos[0])
    })
  )

  act(() => result.current.changePolicy('wait-for-setup'))
  const pressed = result.current
  await vi.waitFor(() => expect(result.current.policy).toBe('start-immediately'))

  expect(await pressed.savePolicy()).toBe(false)
  expect(await result.current.savePolicy()).toBe(true)
  expect(update).toHaveBeenCalledTimes(1)
})
