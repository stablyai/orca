import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { subscribeOwnerAccounts } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { observeManagedRuntimeInstall } from '../installation/managed-runtime-install-status'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { sharedFolderWorkspaceId } from '#shared/workspace/identity/shared-folder-workspace-id'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { offerTeamSharing } from './team-sharing-offered.test-fixture'

// Perf contract (#57091): both streams reopen after an error. A shared bot's computer answers neither, so while
// its chat was open they asked again every 5 and 30 seconds. A paired server of one's own is still asked again.

const SHARED = 'shared-bot-1'
const PAIRED = 'my-server'
const viewOf = (folderWorkspaceId: string): string =>
  teammateViewOwner(personWorkspaceKey({ folderWorkspaceId, botId: 'bot-1', accountId: 'usr_lea' }))
// Someone else's workspace, opened from People: on the shared bot's computer, and on one's own.
const SHARED_VIEW = viewOf(sharedFolderWorkspaceId('1', 'folder-1'))
const OWN_VIEW = viewOf('folder-1')
const asked: string[] = []
let sharing: Awaited<ReturnType<typeof offerTeamSharing>>

beforeEach(async () => {
  vi.useFakeTimers()
  asked.length = 0
  const subscribe = async (
    { selector, method }: { selector: string; method: string },
    { onResponse }: { onResponse: (response: unknown) => void }
  ) => {
    asked.push(`${selector} ${method}`)
    onResponse({ id: '1', ok: false, error: { code: 'forbidden', message: 'no' } })
    return { unsubscribe: () => {} }
  }
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    dispatchEvent: () => true,
    api: { runtimeEnvironments: { subscribe } }
  })
  const share = { environmentId: SHARED, shareId: '1', botId: 'bot-1', botName: 'Scout' }
  sharing = await offerTeamSharing({
    hosts: [{ ...share, ownerName: 'Maya', link: 'live', holds: false, held: [] }],
    sharing: true
  })
})

afterEach(() => {
  sharing.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('never asks a shared bot’s computer for its owner’s accounts or installs, however long its chat is open', async () => {
  const release = [SHARED, SHARED_VIEW, PAIRED, OWN_VIEW].flatMap((environmentId) => [
    subscribeOwnerAccounts(environmentId, () => {}),
    observeManagedRuntimeInstall({
      target: { kind: 'environment', environmentId },
      runtimeId: null,
      agent: 'claude'
    })
  ])
  await vi.advanceTimersByTimeAsync(62_000)
  release.forEach((stop) => stop())
  const count = (call: string): number => asked.filter((entry) => entry === call).length
  for (const shared of [SHARED, SHARED_VIEW]) {
    expect(count(`${shared} accounts.subscribe`)).toBe(0)
    expect(count(`${shared} managedRuntime.subscribe`)).toBe(0)
  }
  for (const own of [PAIRED, OWN_VIEW]) {
    expect(count(`${own} accounts.subscribe`)).toBe(13)
    expect(count(`${own} managedRuntime.subscribe`)).toBe(7)
  }
})

it('knows a shared bot’s computer by its name, before the shares are listed', () => {
  sharing.stop()
  subscribeOwnerAccounts('shared-bot-2', () => {})()
  expect(asked).toEqual([])
})
