import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  forgetHostModelCatalogSnapshots,
  recordHostModelCatalogSnapshot,
  subscribeHostModelCatalogSnapshots
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  prefetchSavedAgentPickerAnswers,
  rememberAgentPickerAnswer,
  savedAgentPickerAnswer
} from './agent-picker-saved-answers'

const callStructuredAgentSessionMock = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructuredAgentSessionMock
}))

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const ENV_READD: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-readd' }

function catalog(modelId: string): AgentSessionModelCatalogResult {
  return {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: [{ id: modelId, label: modelId, isDefault: true, efforts: [] }]
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => {
  callStructuredAgentSessionMock.mockReset()
  forgetHostModelCatalogSnapshots(LOCAL, undefined, { evictHost: true })
  forgetHostModelCatalogSnapshots(ENV_READD, undefined, { evictHost: true })
})

it('prefers a workspace unavailable answer over an account fallback snapshot until cleared', () => {
  const accountList = catalog('account-model')
  const unavailableAnswer: AgentSessionModelCatalogResult = {
    origin: 'unknown',
    unavailable: { reason: 'notSignedIn' }
  }
  recordHostModelCatalogSnapshot(LOCAL, 'claude', null, accountList)
  rememberAgentPickerAnswer(LOCAL, 'claude', 'id:wt-unavail', unavailableAnswer)

  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-unavail')).toEqual(unavailableAnswer)
  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-other')?.origin).toBe('probe')

  const recovered = catalog('workspace-model')
  rememberAgentPickerAnswer(LOCAL, 'claude', 'id:wt-unavail', recovered)
  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-unavail')).toEqual(recovered)
})

// The chat and the picker each write this cache; a chat's later sign-in success must win.
it('clears a cached workspace sign-in failure after a successful direct chat catalog write', () => {
  const signedOut: AgentSessionModelCatalogResult = {
    origin: 'unknown',
    unavailable: { reason: 'notSignedIn' }
  }
  rememberAgentPickerAnswer(LOCAL, 'claude', 'id:wt-recovered', signedOut)

  recordHostModelCatalogSnapshot(LOCAL, 'claude', 'id:wt-elsewhere', catalog('sonnet'))
  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-recovered')).toEqual(signedOut)

  // Closed pickers re-read inside the change notification, so the failure must be gone by then.
  let seenDuringNotify: AgentSessionModelCatalogResult | undefined
  const unsubscribe = subscribeHostModelCatalogSnapshots(() => {
    seenDuringNotify = savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-recovered')
  })
  const recovered = catalog('opus')
  try {
    recordHostModelCatalogSnapshot(LOCAL, 'claude', 'id:wt-recovered', recovered)
  } finally {
    unsubscribe()
  }
  expect(seenDuringNotify).toEqual(recovered)
})

it('rejects a delayed prefetch after a definitive unknown foreground answer', async () => {
  const first = deferred<AgentSessionModelCatalogResult>()
  callStructuredAgentSessionMock.mockReturnValueOnce(first.promise)

  prefetchSavedAgentPickerAnswers(LOCAL, 'id:wt-fg-unknown', ['claude'])
  // A definitive unknown answer leaves savedAgentPickerAnswer undefined and does not bump chatAnswers.
  rememberAgentPickerAnswer(LOCAL, 'claude', 'id:wt-fg-unknown', { origin: 'unknown' })

  first.resolve(catalog('old-saved'))
  await flushMicrotasks()

  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-fg-unknown')).toBeUndefined()
})

it('rejects a delayed prefetch superseded by a direct chat catalog write', async () => {
  const first = deferred<AgentSessionModelCatalogResult>()
  callStructuredAgentSessionMock.mockReturnValueOnce(first.promise)

  prefetchSavedAgentPickerAnswers(LOCAL, 'id:wt-chat', ['claude'])
  const freshChat = catalog('fresh-chat')
  recordHostModelCatalogSnapshot(LOCAL, 'claude', 'id:wt-chat', freshChat)

  first.resolve(catalog('old-saved'))
  await flushMicrotasks()

  expect(savedAgentPickerAnswer(LOCAL, 'claude', 'id:wt-chat')).toEqual(freshChat)
})

it('invalidates in-flight prefetches on evictHost without clobbering replacements', async () => {
  const stale = deferred<AgentSessionModelCatalogResult>()
  const replacement = deferred<AgentSessionModelCatalogResult>()
  callStructuredAgentSessionMock
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(replacement.promise)

  prefetchSavedAgentPickerAnswers(ENV_READD, 'id:wt-env', ['claude'])
  forgetHostModelCatalogSnapshots(ENV_READD, undefined, { evictHost: true })

  // Eviction clears the active entry so a same-host re-add starts a replacement immediately.
  prefetchSavedAgentPickerAnswers(ENV_READD, 'id:wt-env', ['claude'])
  expect(callStructuredAgentSessionMock).toHaveBeenCalledTimes(2)

  // Stale completion must neither commit nor delete the replacement request's identity.
  stale.resolve(catalog('stale-before-evict'))
  await flushMicrotasks()
  expect(savedAgentPickerAnswer(ENV_READD, 'claude', 'id:wt-env')).toBeUndefined()

  prefetchSavedAgentPickerAnswers(ENV_READD, 'id:wt-env', ['claude'])
  expect(callStructuredAgentSessionMock).toHaveBeenCalledTimes(2)

  const fresh = catalog('fresh-after-readd')
  replacement.resolve(fresh)
  await flushMicrotasks()
  expect(savedAgentPickerAnswer(ENV_READD, 'claude', 'id:wt-env')).toEqual(fresh)
})

it('uses an account-level modelsDifferByWorkspace catalog only when no workspace is named', () => {
  const accountCodex: AgentSessionModelCatalogResult = {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    modelsDifferByWorkspace: true,
    models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', isDefault: true, efforts: [] }]
  }
  recordHostModelCatalogSnapshot(LOCAL, 'codex', null, accountCodex)

  const workspaceLess = savedAgentPickerAnswer(LOCAL, 'codex', undefined)
  expect(workspaceLess?.origin).toBe('probe')
  expect(workspaceLess?.origin === 'probe' ? workspaceLess.models.map((m) => m.id) : []).toEqual([
    'gpt-6.3-astra'
  ])
  expect(workspaceLess?.origin === 'probe' ? workspaceLess.models[0]?.isDefault : undefined).toBe(
    false
  )
  // Must still never leak into a specific workspace whose config can differ.
  expect(savedAgentPickerAnswer(LOCAL, 'codex', 'id:wt-1')).toBeUndefined()

  // Conversely, a specific workspace's modelsDifferByWorkspace catalog must not leak to workspace-less launches.
  forgetHostModelCatalogSnapshots(LOCAL, ['codex'])
  recordHostModelCatalogSnapshot(LOCAL, 'codex', 'id:wt-1', accountCodex)
  expect(savedAgentPickerAnswer(LOCAL, 'codex', undefined)).toBeUndefined()
  expect(savedAgentPickerAnswer(LOCAL, 'codex', 'id:wt-1')).toEqual(accountCodex)
})
