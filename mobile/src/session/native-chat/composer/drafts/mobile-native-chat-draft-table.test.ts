import AsyncStorage from '@react-native-async-storage/async-storage'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  pruneMobileNativeChatTabDrafts,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatDraftText,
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
  deliverTerminalWords,
  followMovedTerminalDrafts,
  holdTerminalWords
} from './mobile-unsent-terminal-words'
import { flushMobileNativeChatDraftSave } from './mobile-native-chat-draft-persistence'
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
  settleMobileNativeChatInFlightSend(id, 'kept')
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

const draftAt = (w: string, id: string) => readMobileNativeChatDraftText(`host\0${w}\0${id}`)
const termTab = (id: string, sessionId: string) => ({
  type: 'terminal' as const,
  id,
  nativeChatIdentity: {
    terminal: 'term',
    agent: 'claude' as const,
    sessionId,
    transcriptPath: null
  }
})
const movedTerminal = termTab('terminal-tab', 'conversation')
const chatTab = (id: string, conversationId?: string) => ({
  type: 'agent-session' as const,
  id,
  sessionId: `session-${id}`,
  ...(conversationId ? { conversationId } : {})
})

it("keeps a moved terminal's unsent words, over an empty read too, until its chat is listed", async () => {
  const words = holdTerminalWords('host', 'moved', 'terminal-tab', 'conversation')
  expect(await words.keep('typed in the terminal')).toBe(true)
  expect(await words.keep('')).toBe(true)
  setMobileNativeChatDraftText('host\0moved\0terminal-tab', 'typed on the phone')
  words.leave()
  pruneMobileNativeChatTabDrafts('host', 'moved', [], [])
  await deliverTerminalWords('host', 'moved', [])
  await deliverTerminalWords('host', 'moved', [movedTerminal])
  await deliverTerminalWords('host', 'moved', [chatTab('chat-tab', 'conversation')])
  expect(draftAt('moved', 'chat-tab')).toContain('typed in the terminal')
  expect(draftAt('moved', 'chat-tab')).toContain('typed on the phone')
})

it('keeps moved words saved while the storage refuses their new place', async () => {
  const words = holdTerminalWords('host', 'refused', 'terminal-tab', 'conversation')
  expect(await words.keep('typed in the terminal')).toBe(true)
  words.leave()
  const refuse = vi.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('full'))
  await deliverTerminalWords('host', 'refused', [chatTab('chat-tab', 'conversation')])
  await flushMobileNativeChatDraftSave('host\0refused\0chat-tab')
  refuse.mockRestore()
  const saved = await readLegacySlot('orca:terminalDrafts:host:refused')
  expect([...saved.values()].map((draft) => draft.text)).toEqual(['typed in the terminal'])
})

it("gives a gone terminal's draft once to its replacement whether opened before or after close", () => {
  const follow = followMovedTerminalDrafts
  const other = { ...movedTerminal, id: 'other-terminal' }
  const older = chatTab('older-chat', 'conversation')
  const unnamed = chatTab('chat-tab')
  const named = chatTab('chat-tab', 'conversation')
  setMobileNativeChatDraftText('host\0gone\0terminal-tab', 'typed on the phone')
  const g0 = [movedTerminal, other, older]
  const g1 = [other, older]
  expect(follow('host', 'gone', g0, g1)).toEqual(['terminal-tab'])
  expect([draftAt('gone', 'other-terminal'), draftAt('gone', 'older-chat')]).toEqual(['', ''])
  follow('host', 'gone', g1, [...g1, unnamed])
  follow('host', 'gone', [...g1, unnamed], [...g1, named])
  expect(draftAt('gone', 'chat-tab')).toBe('typed on the phone')
  setMobileNativeChatDraftText('host\0prov\0terminal-tab', 'west pier draft')
  const f2 = [movedTerminal, older, unnamed]
  const f3 = [older, unnamed]
  const f4 = [older, named]
  expect(follow('host', 'prov', [movedTerminal, older], f2)).toEqual([])
  expect(follow('host', 'prov', f2, f3)).toEqual(['terminal-tab'])
  expect(follow('host', 'prov', f3, f4)).toEqual([])
  expect(draftAt('prov', 'older-chat')).toBe('')
  expect(draftAt('prov', 'chat-tab')).toBe('west pier draft')
  setMobileNativeChatDraftText('host\0prov\0chat-tab', 'edited')
  expect(follow('host', 'prov', f4, f4)).toEqual([])
  expect(draftAt('prov', 'chat-tab')).toBe('edited')
})

it('shares one prior-ID set per removal batch, expires cleanly, and indexes delivery once', async () => {
  const follow = followMovedTerminalDrafts
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  const stay = [chatTab('stay', 'stay-conv')]
  const prior = [
    ...Array.from({ length: 20 }, (_, i) => {
      setMobileNativeChatDraftText(`host\0batch\0t${i}`, `draft-${i}`)
      return termTab(`t${i}`, `c${i}`)
    }),
    ...stay
  ]
  try {
    const mapSpy = vi.spyOn(prior, 'map')
    expect(follow('host', 'batch', prior, stay)).toHaveLength(20)
    expect(mapSpy).toHaveBeenCalledTimes(1)
    expect(follow('host', 'batch', stay, [...stay, chatTab('n0', 'c0')])).toHaveLength(19)
    expect(draftAt('batch', 'n0')).toBe('draft-0')
    now.mockReturnValue(45_000)
    expect(follow('host', 'unrelated', stay, stay)).toEqual([])
    expect(follow('host', 'batch', stay, [...stay, chatTab('l1', 'c1')])).toEqual([])
    expect(draftAt('batch', 'l1')).toBe('')
    for (let i = 0; i < 20; i++) {
      const w = holdTerminalWords('host', 'deliver', `term-${i}`, `conv-${i}`)
      await w.keep(`words-${i}`)
      w.leave()
    }
    let idReads = 0
    const tabs = Array.from({ length: 20 }, (_, i) => {
      const base = chatTab(`shown-${i}`, i === 5 ? 'conv-5' : `other-${i}`)
      return Object.defineProperty(base, 'id', {
        get: () => {
          idReads += 1
          return `shown-${i}`
        }
      })
    })
    await deliverTerminalWords('host', 'deliver', tabs)
    expect(idReads).toBe(20)
    expect(draftAt('deliver', 'shown-5')).toBe('words-5')
    await deliverTerminalWords('host', 'deliver', [chatTab('later-6', 'conv-6')])
    expect(draftAt('deliver', 'later-6')).toBe('words-6')
  } finally {
    now.mockRestore()
  }
})
