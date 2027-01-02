import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import { translate } from '../../../../i18n/mobile-i18n'
import { publishPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { mountFixture } from '../../../../test-support/mount-fixture'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { closeMobileQueuedEditDraft } from './mobile-queued-message-edit-draft'
import { createMobileQueuedEdit } from './mobile-queued-message-edit-open'
import { mobileQueuedMessageCards } from './mobile-structured-queued-message-cards'

const message = (path: string): AgentSessionQueuedMessage => ({
  messageId: 'queued',
  position: 0,
  state: 'waiting',
  body: {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text: 'Delete the tests' },
      { type: 'image-ref', path }
    ]
  }
})

type Leaving = {
  text?: string
  queued?: AgentSessionQueuedMessage
  storable?: boolean
  deleteFingerprintCapable?: boolean
  /** Another phone saves its own change while this one stores the chat box. */
  rivalSaves?: boolean
}

/** Leaves the queued message's edit unsaved; returns what happened from then on, in order. */
async function leaveEdit(
  tabId: string,
  {
    text = 'Do NOT delete the tests',
    queued = message('/host/a.png'),
    storable = true,
    deleteFingerprintCapable = false,
    rivalSaves = false
  }: Leaving = {}
) {
  const events: string[] = []
  const deleteParams: unknown[] = []
  let row: string | null = null
  let holds = 'held'
  publishPageDeviceStore({
    available: () => true,
    read: async () => ({ status: 'ok', values: [row] }),
    write: async (_, ops) => {
      holds = rivalSaves ? 'changed' : 'held'
      if (!storable) {
        return { written: false, refusal: 'unavailable' }
      }
      row = ops[0]?.value ?? null
      events.push('stored')
      return { written: true }
    }
  })
  const client = mountFixture<RpcClient>({
    sendRequest: async (method, params) => {
      const action = /"action":"(\w+)"/.exec(JSON.stringify(params))?.[1]
      events.push(action ?? method)
      if (method === 'agentSession.queuedMessageDelete') {
        deleteParams.push(params)
      }
      const result = action ? { status: holds } : { ok: true, value: { deleted: true } }
      return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
    }
  })
  const edit = createMobileQueuedEdit(
    {
      sessionKey: tabId,
      sessionId: 'session',
      client,
      chatActive: true,
      enabled: true,
      deleteFingerprintCapable,
      composerScopeKey: `host\0worktree-${tabId}\0${tabId}`,
      messages: [queued],
      cards: mobileQueuedMessageCards([queued], [], translate, { chatAgent: 'claude' }),
      fence: 7,
      mutate: async () => ({ status: 'rejected' }),
      remove: async () => false,
      appendComposerText: undefined,
      onSendError: () => {}
    },
    'queued',
    () => client,
    () => {}
  )
  if (!edit) {
    throw new Error('the message could not be edited')
  }
  await edit.lease.acquired
  edit.text = text
  events.length = 0
  closeMobileQueuedEditDraft(edit, true)
  await vi.waitFor(() => expect(events).toContain('release'))
  return {
    events,
    deleteParams,
    fingerprint: edit.fingerprint,
    saved: row === null ? null : decodeDeviceStoreValue(row)
  }
}

afterEach(() => publishPageDeviceStore(null))

it('removes a queued message only after its changed text and picture are stored', async () => {
  const { events, saved } = await leaveEdit('replaced')
  expect(events.slice(events.lastIndexOf('stored'))).toEqual([
    'stored',
    'acquire',
    'agentSession.queuedMessageDelete',
    'release'
  ])
  expect(saved).toMatchObject({
    chatDrafts: {
      replaced: { text: 'Do NOT delete the tests', images: [{ path: '/host/a.png' }] }
    }
  })
})

it('keeps the queued message when the chat box could not be stored', async () => {
  expect((await leaveEdit('refused', { storable: false })).events).toEqual(['release'])
})

it('keeps the queued message when its picture does not fit in the storage', async () => {
  let path = ''
  for (let seed = 1; path.length <= DEVICE_STORE_MAX_VALUE_LENGTH * 2;) {
    seed = (seed * 48271) % 2147483647
    path += seed.toString(36)
  }
  const { events } = await leaveEdit('too-large', { text: '', queued: message(path) })
  expect(events).not.toContain('agentSession.queuedMessageDelete')
})

it('keeps a queued message another phone changed while the chat box was being stored', async () => {
  const { events } = await leaveEdit('changed', { rivalSaves: true })
  expect(events.slice(events.lastIndexOf('stored'))).toEqual(['stored', 'acquire', 'release'])
})

it('keeps a queued message that is for another agent', async () => {
  const queued = { ...message('/host/a.png'), targetAgent: 'codex' as const }
  const { events } = await leaveEdit('other-agent', { queued })
  expect(events.filter((event) => event !== 'stored')).toEqual(['release'])
})

it('sends expectedBodyFingerprint on replacement delete only when the host supports it', async () => {
  const capable = await leaveEdit('delete-fp', { deleteFingerprintCapable: true })
  expect(capable.deleteParams).toEqual([
    expect.objectContaining({ messageId: 'queued', expectedBodyFingerprint: capable.fingerprint })
  ])
  const legacy = await leaveEdit('delete-legacy', { deleteFingerprintCapable: false })
  expect(legacy.deleteParams).toHaveLength(1)
  expect(legacy.deleteParams[0]).not.toHaveProperty('expectedBodyFingerprint')
})
