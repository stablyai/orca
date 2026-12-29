// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emitGitHubSavedFiltersChanged } from '@/lib/github-saved-filters-changed'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

const { callHost, callEnvironment } = vi.hoisted(() => ({
  callHost: vi.fn(),
  callEnvironment: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: callHost,
  callEnvironmentEnvelope: callEnvironment
}))

import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import { createWebSettingsApi } from './web-settings-api'

const hostFilter = { id: 'a', name: 'Host', query: 'is:open' }
const newFilter = { id: 'b', name: 'New', query: 'is:closed' }
const { settings } = createWebSettingsApi()

function pairing(pairingRevision: number): StoredWebRuntimeEnvironment {
  return {
    id: 'host',
    name: 'host',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision,
    lastUsedAt: 1,
    runtimeId: 'runtime',
    preferredEndpointId: 'endpoint',
    endpoints: []
  }
}

function hostReply(filters?: (typeof hostFilter)[]): { settings: object } {
  return { settings: filters ? { githubSavedFilters: filters } : { compactWorktreeCards: true } }
}

const shownFilters = (): unknown => settings.getSync!()?.githubSavedFilters

beforeEach(() => {
  window.localStorage.clear()
  callHost.mockReset()
  callEnvironment.mockReset()
  webRuntimeState.githubSavedFiltersHost = null
  webRuntimeState.activeEnvironment = pairing(1)
})

describe('paired web GitHub saved filters', () => {
  it('publishes only the active pairing’s newest change and stops on unsubscribe', async () => {
    const notify = vi.fn()
    const stop = settings.onChanged!(notify)
    try {
      emitGitHubSavedFiltersChanged('other')
      expect(callHost).not.toHaveBeenCalled()
      let finish = (_value: object): void => {}
      callHost.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      emitGitHubSavedFiltersChanged('host')
      callHost.mockResolvedValueOnce(hostReply([newFilter]))
      emitGitHubSavedFiltersChanged('host')
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith({ githubSavedFilters: [newFilter] })
      )
      finish(hostReply([hostFilter]))
      await Promise.resolve()
      expect(shownFilters()).toEqual([newFilter])
      expect(notify).toHaveBeenCalledTimes(1)
      expect(getStoredSettings().githubSavedFilters).toEqual([])
    } finally {
      stop()
    }
    emitGitHubSavedFiltersChanged('host')
    expect(callHost).toHaveBeenCalledTimes(2)
  })

  it('loads the host list and sends a new filter to the host', async () => {
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    expect((await settings.get!()).githubSavedFilters).toEqual([hostFilter])

    const githubSavedFilters = [hostFilter, newFilter]
    callEnvironment.mockResolvedValueOnce({ ok: true, result: hostReply(githubSavedFilters) })
    const saved = await settings.set!({ githubSavedFilters })

    expect(callEnvironment.mock.calls[0]?.slice(0, 3)).toEqual([
      'host',
      'settings.update',
      { githubSavedFilters, expectedGitHubSavedFilters: [hostFilter] }
    ])
    expect(saved.githubSavedFilters).toEqual(githubSavedFilters)
    expect(shownFilters()).toEqual(githubSavedFilters)
  })

  it('reports a rejected write and keeps the host list', async () => {
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    await settings.get!()
    callEnvironment.mockRejectedValueOnce(new Error('offline'))
    await expect(settings.set!({ githubSavedFilters: [newFilter] })).rejects.toThrow('offline')
    expect(shownFilters()).toEqual([hostFilter])
  })

  it('keeps the browser list for an older host', async () => {
    callHost.mockResolvedValue(hostReply())
    await settings.get!()
    await settings.set!({ githubSavedFilters: [newFilter] })
    await settings.set!({ compactWorktreeCards: true })
    expect(callEnvironment).not.toHaveBeenCalled()
    expect(shownFilters()).toEqual([newFilter])
  })

  it('shows a host list only while its pairing is active, and keeps the browser list', async () => {
    writeStoredSettings({ ...getStoredSettings(), githubSavedFilters: [newFilter] })
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    await settings.get!()
    expect(shownFilters()).toEqual([hostFilter])

    webRuntimeState.activeEnvironment = pairing(2)
    expect(shownFilters()).toEqual([newFilter])
    webRuntimeState.activeEnvironment = null
    expect(shownFilters()).toEqual([newFilter])
  })

  it('refuses a save while the host has not answered', async () => {
    callHost.mockRejectedValueOnce(new Error('offline'))
    await settings.get!()
    await expect(settings.set!({ githubSavedFilters: [newFilter] })).rejects.toThrow('not loaded')
    expect(getStoredSettings().githubSavedFilters ?? []).toEqual([])
  })

  it('ignores a read that started before a write settled', async () => {
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    await settings.get!()
    let answerRead = (_reply: object): void => {}
    callHost.mockReturnValueOnce(new Promise((resolve) => (answerRead = resolve)))
    const lateRead = settings.get!()
    callEnvironment.mockResolvedValueOnce({
      ok: true,
      result: hostReply([hostFilter, newFilter])
    })
    await settings.set!({ githubSavedFilters: [hostFilter, newFilter] })
    answerRead(hostReply([hostFilter]))
    await lateRead
    expect(shownFilters()).toEqual([hostFilter, newFilter])
  })

  it('keeps the new pairing’s read when a reply from the old pairing arrives late', async () => {
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    await settings.get!()
    let answerWrite = (_reply: object): void => {}
    callEnvironment.mockReturnValueOnce(new Promise((resolve) => (answerWrite = resolve)))
    const oldWrite = settings.set!({ githubSavedFilters: [hostFilter, newFilter] }).catch(() => {})

    webRuntimeState.activeEnvironment = pairing(2)
    let answerRead = (_reply: object): void => {}
    callHost.mockReturnValueOnce(new Promise((resolve) => (answerRead = resolve)))
    const newRead = settings.get!()
    answerWrite({ ok: true, result: hostReply([hostFilter, newFilter]) })
    await oldWrite
    answerRead(hostReply([newFilter]))
    await newRead
    expect(shownFilters()).toEqual([newFilter])
  })

  it.each([
    ['lands before', true],
    ['is pending at', false]
  ])('keeps another client’s newer list when its refresh %s the write reply', async (_, first) => {
    callHost.mockResolvedValueOnce(hostReply([hostFilter]))
    await settings.get!()
    let answerWrite = (_reply: object): void => {}
    callEnvironment.mockReturnValueOnce(new Promise((resolve) => (answerWrite = resolve)))
    const write = settings.set!({ githubSavedFilters: [hostFilter, newFilter] })
    await vi.waitFor(() => expect(callEnvironment).toHaveBeenCalled())

    const notify = vi.fn()
    const stop = settings.onChanged!(notify)
    let answerRefresh = (_reply: object): void => {}
    callHost.mockReturnValueOnce(new Promise((resolve) => (answerRefresh = resolve)))
    callHost.mockResolvedValue(hostReply([newFilter]))
    emitGitHubSavedFiltersChanged('host')
    if (first) {
      answerRefresh(hostReply([newFilter]))
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    }
    answerWrite({ ok: true, result: hostReply([hostFilter, newFilter]) })
    await write
    answerRefresh(hostReply([newFilter]))
    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    stop()
    expect(shownFilters()).toEqual([newFilter])
  })
})
