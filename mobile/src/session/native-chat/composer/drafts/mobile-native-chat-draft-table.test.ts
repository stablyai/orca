import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { sentBotItemCommentSkills } from '#shared/bots/items/bot-item-comment-skills'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatDraftText,
  recordMobileNativeChatSkillPick,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatDraft
} from './mobile-native-chat-draft-table'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  returnMobileNativeChatDraftAttachments,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  beginMobileNativeChatInFlightSend,
  countMobileNativeChatDraftImagesWithRecoverableSends,
  settleMobileNativeChatInFlightSend
} from '../delivery/mobile-native-chat-in-flight-sends'
import type { MobileNativeChatSendOutcome } from '../delivery/mobile-native-chat-send'
import { useMobileStructuredNativeChatSendBridge } from '../delivery/use-mobile-structured-native-chat-send-bridge'
import { seedLauncherChatDraft } from '../../../../new-workspace/creation/seed-launcher-chat-draft'
import { persistMirroredReadBack } from '../../../../storage/mirrored-storage-keys'
import { seedMobileCreatedChatDraft } from './mobile-created-chat-draft'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import { NO_APP_FACTS } from '../../../../mobile-web-shell/bridge/app-page/bridge-app-page'
import { createComputerRows } from '../../../../mobile-web-shell/bridge/app-page/computer-rows'
import {
  publishComputerDeviceStores,
  publishPageDeviceStore,
  type PageDeviceStore
} from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { loadMobileNativeChatDrafts } from './mobile-native-chat-draft-persistence'
import { readLegacySlot } from './mobile-native-chat-fallback-draft-slot'
import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

vi.mock('../../../../device-store/device-store', () => ({
  processDeviceStore: () => ({
    read: async () => ({ status: 'ok', values: [null] })
  })
}))

const chat = 'host\0workspace\0tab'

it('keeps launcher prompts on their own desktop when workspace and tab IDs match', async () => {
  expect(await seedMobileCreatedChatDraft('host-a', 'shared', 'tab', 'first')).toBe(true)
  expect(await seedMobileCreatedChatDraft('host-b', 'shared', 'tab', 'second')).toBe(true)

  expect((await readLegacySlot('orca:terminalDrafts:host-a:shared')).get('tab')?.text).toBe('first')
  expect((await readLegacySlot('orca:terminalDrafts:host-b:shared')).get('tab')?.text).toBe(
    'second'
  )
})

it('keeps two computers’ drafts apart on Home’s page, and what their own pages saved', async () => {
  const rows = new Map<string, string | null>()
  const chatRow = (hostId: string): string => `${hostId} draft:chat:floating-workspace:`
  const saved = (hostId: string) => decodeDeviceStoreValue(rows.get(chatRow(hostId)) ?? '')
  const chatOf = (hostId: string, tab: string) => `${hostId}\0floating-workspace\0${tab}`
  const storeOf = (hostId: string): PageDeviceStore => ({
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(`${hostId} ${key}`) ?? null)
    }),
    write: async (_table, ops) => {
      ops.forEach(({ key, value }) => rows.set(`${hostId} ${key}`, value))
      return { written: true }
    }
  })
  publishComputerDeviceStores(
    createComputerRows({
      facts: () => NO_APP_FACTS,
      onFacts: () => () => {},
      hold: () => {},
      release: () => {},
      storeOf,
      openStore: async (hostId) => storeOf(hostId)
    })
  )
  vi.useFakeTimers()
  try {
    for (const hostId of ['host-1', 'host-2']) {
      await loadMobileNativeChatDrafts(hostId, 'floating-workspace')
      editMobileNativeChatDraft(chatOf(hostId, 'tab'), `for ${hostId}`)
    }
    await vi.advanceTimersByTimeAsync(300)
    expect(saved('host-1')).toMatchObject({ chatDrafts: { tab: { text: 'for host-1' } } })
    expect(saved('host-2')).toMatchObject({ chatDrafts: { tab: { text: 'for host-2' } } })

    // The first computer's own page has added another chat's draft.
    const chatDrafts = { tab: { text: 'for host-1' }, other: { text: 'from its own page' } }
    rows.set(chatRow('host-1'), encodeDeviceStoreValue({ chatDrafts }))
    editMobileNativeChatDraft(chatOf('host-1', 'tab'), 'more on Home')
    await vi.advanceTimersByTimeAsync(300)
    expect(saved('host-1')).toMatchObject({
      chatDrafts: { tab: { text: 'more on Home' }, other: { text: 'from its own page' } }
    })
    expect(readMobileNativeChatDraftText(chatOf('host-2', 'other'))).toBe('')
  } finally {
    vi.useRealTimers()
    publishPageDeviceStore(null)
  }
})

it('does not restore a consumed handoff when the native launcher opens another chat', async () => {
  const key = 'orca:terminalDrafts:desktop:project'
  expect(await seedLauncherChatDraft('desktop', 'project', 'first', 'old')).toBe(true)
  // The session has read the first handoff and will clear the slot once it commits.
  expect(await seedLauncherChatDraft('desktop', 'project', 'second', 'new')).toBe(false)
  expect((await readLegacySlot(key)).get('first')?.text).toBe('old')
  await persistMirroredReadBack(key, null)
  expect(await seedLauncherChatDraft('desktop', 'project', 'second', 'new')).toBe(true)
  expect(await seedLauncherChatDraft('desktop', 'project', 'second', 'overwrite')).toBe(false)
  const saved = await readLegacySlot(key)
  expect(saved.has('first')).toBe(false)
  expect(saved.get('second')?.text).toBe('new')
})

it('never mixes an answer with the words the chat holds', () => {
  const closeUntouched = answerInMobileNativeChatBox(chat, 'first')
  closeUntouched()
  // A record here would outrank the chat's words still loading from disk.
  expect(readMobileNativeChatDraft(chat, null)).toBeUndefined()

  editMobileNativeChatDraft(chat, 'to the chat')
  const chatEdits = readMobileNativeChatDraftEditGeneration(chat)
  const closeFirst = answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  editMobileNativeChatDraft(chat, 'to the question')
  const answerEdits = readMobileNativeChatDraftEditGeneration(chat)

  // A chat message that goes out, or comes back refused, while the box holds an answer.
  clearMobileNativeChatDraftForSend(chat, chatEdits, 'to the chat')
  expect(readMobileNativeChatDraft(chat, null)?.text).toBe('')
  setMobileNativeChatDraftText(chat, 'refused')
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question')

  closeFirst()
  expect(readMobileNativeChatDraftText(chat)).toBe('refused')
  // A send confirmed after the answer lost the box leaves the words added since.
  editMobileNativeChatDraft(chat, (text) => `${text}, spoken`, 'first')
  clearMobileNativeChatDraftForSend(chat, answerEdits, 'to the question', 'first')
  expect(readMobileNativeChatDraft(chat, 'first')?.text).toBe('to the question, spoken')
  expect(readMobileNativeChatDraftText(chat)).toBe('refused')

  const closeSecond = answerInMobileNativeChatBox(chat, 'second')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  closeSecond()
  answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question, spoken')
})

it('takes the outgoing photo before delivery and restores only that photo after a lost reply', () => {
  const scope = 'host\0workspace\0photo-send'
  const destination = mobileNativeChatDraftDestination(scope)
  const sent = { id: 'sent', path: '/tmp/sent.png', previewUri: 'file:///sent.png' }
  const next = { id: 'next', path: '/tmp/next.png', previewUri: 'file:///next.png' }
  const imagePaths = () => readMobileNativeChatDraftInputs(scope).images.map((image) => image.path)
  editMobileNativeChatDraft(scope, 'describe [Image #1]')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [sent] }))
  const editGeneration = readMobileNativeChatDraftEditGeneration(scope)
  clearMobileNativeChatDraftForSend(destination, editGeneration, 'describe [Image #1]')
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: destination,
      draftEditGeneration: editGeneration,
      pendingKey: null,
      normalizedText: 'describe [Image #1]',
      boundary: {},
      sentAt: 0
    },
    'structured',
    'describe [Image #1]',
    { clientMessageId: 'photo-send', intent: { carried: { images: [sent], files: [] } } }
  )!
  expect(readMobileNativeChatDraftText(scope)).toBe('')
  expect(imagePaths()).toEqual([])

  editMobileNativeChatDraft(scope, 'new draft [Image #1]')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [next] }))
  expect(returnMobileNativeChatInFlightSend(id)).toBe(true)
  expect(readMobileNativeChatDraftText(scope)).toBe('new draft [Image #1]\n\ndescribe [Image #2]')
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
  expect(returnMobileNativeChatInFlightSend(id)).toBe(false)
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
})

it('reserves a full pending photo batch only in its own composer until delivery settles', () => {
  const scope = 'host\0workspace\0full-photo-send'
  const draftDestination = mobileNativeChatDraftDestination(scope)
  const images = Array.from({ length: 20 }, (_, index) => ({
    id: `image-${index}`,
    path: `/tmp/image-${index}.png`,
    previewUri: ''
  }))
  updateMobileNativeChatDraftInputs(draftDestination, (draft) => ({ ...draft, images }))
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination,
      draftEditGeneration: 0,
      pendingKey: null,
      normalizedText: '',
      boundary: {},
      sentAt: 0
    },
    'structured',
    '',
    { intent: { carried: { images, files: [] } } }
  )
  expect(readMobileNativeChatDraftInputs(scope).images).toEqual([])
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(chat)).toBe(0)
  returnMobileNativeChatDraftAttachments(draftDestination, images, [])
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  settleMobileNativeChatInFlightSend(id)
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  updateMobileNativeChatDraftInputs(draftDestination, (draft) => ({ ...draft, images: [] }))
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(0)
})

it('returns the photos and files of a rejected send once each, after ones attached meanwhile', async () => {
  const scope = 'host\0workspace\0rejected-send'
  const photo = (id: string) => ({ id, path: `/tmp/${id}.png`, previewUri: '' })
  const file = { id: 'notes', name: 'notes.txt', mime: 'text/plain', byteLength: 1, path: '/tmp/n' }
  const reply = Promise.withResolvers<MobileNativeChatSendOutcome>()
  let bridge!: ReturnType<typeof useMobileStructuredNativeChatSendBridge>
  function Harness(): null {
    const drafts = useMobileNativeChatDrafts({
      hostId: 'host',
      worktreeId: 'workspace',
      tabId: 'rejected-send',
      sessionId: 'session',
      messages: [],
      transcriptSettled: true
    })
    bridge = useMobileStructuredNativeChatSendBridge({
      ...drafts,
      agent: 'claude',
      sendStructured: () => reply.promise,
      holdUnconfirmed: () => {},
      onSendError: () => {}
    })
    return null
  }
  let renderer!: ReturnType<typeof create>
  await act(async () => {
    renderer = create(createElement(Harness))
  })
  const carried = { images: [photo('a'), photo('b')], files: [file] }
  editMobileNativeChatDraft(scope, 'compare [Image #2]')
  updateMobileNativeChatDraftInputs(scope, (draft) => ({ ...draft, ...carried }))

  const outcome = bridge.sendWithOutcome('compare [Image #2]', [], undefined, [], undefined, {
    carried
  })
  expect(readMobileNativeChatDraftInputs(scope)).toMatchObject({ images: [], files: [] })
  updateMobileNativeChatDraftInputs(scope, (draft) => ({ ...draft, images: [photo('c')] }))
  reply.resolve('rejected')
  await outcome

  const { images, files } = readMobileNativeChatDraftInputs(scope)
  expect(images.map(({ id }) => id)).toEqual(['c', 'a', 'b'])
  expect(files).toEqual([file])
  expect(readMobileNativeChatDraftText(scope)).toBe('compare [Image #3]')
  act(() => renderer.unmount())
})

it('keeps a picked scanned slash skill across edits before or after in an inline answer', () => {
  const scope = 'host\0workspace\0inline-slash-skill'
  const close = answerInMobileNativeChatBox(scope, 'q1')
  try {
    editMobileNativeChatDraft(scope, '/review ')
    recordMobileNativeChatSkillPick(scope, {
      token: '/review',
      sources: [{ skillFilePath: '/skills/review/SKILL.md' }]
    })
    editMobileNativeChatDraft(scope, '/review check auth')
    expect(readMobileNativeChatDraftInputs(scope).skills).toEqual([
      { name: 'review', path: '/skills/review/SKILL.md' }
    ])
    editMobileNativeChatDraft(scope, 'p/review')
    editMobileNativeChatDraft(scope, 'please/review')
    const glued = readMobileNativeChatDraftInputs(scope).skills
    expect(glued).toEqual([{ name: 'review', path: '/skills/review/SKILL.md' }])
    expect(sentBotItemCommentSkills('please/review', glued, 'claude')).toEqual([])
    editMobileNativeChatDraft(scope, 'please /review')
    const picks = readMobileNativeChatDraftInputs(scope).skills
    expect(sentBotItemCommentSkills('please /review', picks, 'claude')).toEqual([
      { name: 'review', path: '/skills/review/SKILL.md' }
    ])
    editMobileNativeChatDraft(scope, 'please /revie')
    editMobileNativeChatDraft(scope, 'please /review')
    expect(readMobileNativeChatDraftInputs(scope).skills).toEqual([])
  } finally {
    close()
  }
})

it('does not record a scanned slash skill file in a regular chat draft', () => {
  const scope = 'host\0workspace\0chat-scanned-skill'
  editMobileNativeChatDraft(scope, '/review ')
  recordMobileNativeChatSkillPick(scope, {
    token: '/review',
    sources: [{ skillFilePath: '/skills/review/SKILL.md' }]
  })
  expect(readMobileNativeChatDraftInputs(scope).skills).toEqual([])
})

it('prunes a picked Codex skill in a regular chat when replaced by a slash token', () => {
  const scope = 'host\0workspace\0chat-codex-slash-prune'
  editMobileNativeChatDraft(scope, '$plan ')
  recordMobileNativeChatSkillPick(scope, { token: '$plan', path: '/skills/plan/SKILL.md' })
  expect(readMobileNativeChatDraftInputs(scope).skills).toEqual([
    { name: 'plan', path: '/skills/plan/SKILL.md' }
  ])
  editMobileNativeChatDraft(scope, '/plan check auth')
  expect(readMobileNativeChatDraftInputs(scope).skills).toEqual([])
})
