// @vitest-environment happy-dom
// Overlapping saves of the two lists must not lose either one, nor the list workers keep.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  sharedFallbackSettingsUpdate,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useSharedFallbackLists } from './use-shared-fallback-lists'

type FakeHost = {
  settings: Record<string, unknown>
  replies: (() => void)[]
  readable: boolean
  refuses: boolean
}
const host = vi.hoisted((): FakeHost => ({
  settings: {},
  replies: [],
  readable: true,
  refuses: false
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, updates: object) => {
    if (method === 'settings.update') {
      if (host.refuses) {
        await new Promise<void>((reply) => host.replies.push(reply))
        throw new Error('host refused the write')
      }
      Object.assign(host.settings, sharedFallbackSettingsUpdate(updates, host.settings))
      const settings = { ...host.settings }
      await new Promise<void>((reply) => host.replies.push(reply))
      return { settings }
    }
    if (!host.readable) {
      throw new Error('host is busy')
    }
    return { settings: { ...host.settings } }
  }
}))

afterEach(() => {
  cleanup()
  Object.assign(host, { settings: {}, replies: [], readable: true, refuses: false })
  vi.restoreAllMocks()
})

const list = (...agents: FallbackAgentEntry['agent'][]) => agents.map((agent) => ({ agent }))

it('keeps the workers’ copy and both edits when two lists are saved at once', async () => {
  Object.assign(host.settings, {
    sharedFallbackAgents: ['codex', 'gemini'],
    sharedFallbackEntries: [],
    sharedWorkerFallbackAgents: null,
    sharedWorkerFallbackEntries: []
  })
  const hostScope: SettingsHostScope = {
    target: { kind: 'environment', environmentId: 'env-1' },
    available: true
  }
  const settings = getDefaultSettings('/fixture')
  const { result } = renderHook(() => useSharedFallbackLists(settings, hostScope))
  await act(async () => {})
  expect(result.current.worker.list).toEqual(list('codex', 'gemini'))

  // Only the write's own reply can tell what it saved.
  host.readable = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => result.current.chat.edit(list('kiro')))
  await act(async () => host.replies.shift()!())
  expect(result.current.worker.list).toEqual(list('codex', 'gemini'))
  await act(async () => result.current.chat.edit(list('grok')))
  await act(async () =>
    result.current.worker.edit([...result.current.worker.list, ...list('kimi')])
  )

  // The replies land out of order.
  await act(async () => host.replies[1]!())
  await act(async () => host.replies[0]!())
  expect(result.current.chat.list).toEqual(list('grok'))
  expect(result.current.worker.list).toEqual(list('codex', 'gemini', 'kimi'))
  expect(host.settings).toMatchObject({
    sharedFallbackAgents: ['grok'],
    sharedWorkerFallbackAgents: ['codex', 'gemini', 'kimi']
  })
})

it('keeps a saved chat list when a later worker save and its re-read both fail', async () => {
  Object.assign(host.settings, {
    sharedFallbackAgents: ['codex'],
    sharedFallbackEntries: [],
    sharedWorkerFallbackAgents: ['gemini'],
    sharedWorkerFallbackEntries: []
  })
  const hostScope: SettingsHostScope = {
    target: { kind: 'environment', environmentId: 'env-1' },
    available: true
  }
  const settings = getDefaultSettings('/fixture')
  const { result } = renderHook(() => useSharedFallbackLists(settings, hostScope))
  await act(async () => {})
  host.readable = false
  vi.spyOn(console, 'error').mockImplementation(() => {})

  await act(async () => result.current.chat.edit(list('kiro')))
  host.refuses = true
  await act(async () => result.current.worker.edit(list('kimi')))
  await act(async () => host.replies[0]!())
  await act(async () => host.replies[1]!())
  expect(result.current.chat.list).toEqual(list('kiro'))
  expect(result.current.worker.list).toEqual(list('gemini'))
})
