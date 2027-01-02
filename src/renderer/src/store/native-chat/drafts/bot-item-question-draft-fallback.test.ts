// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemClearDeliveredAnswers,
  botItemHeldAnswersScope
} from '@/components/bots/items/questions/bot-item-held-answers'
import {
  botItemClearDeliveredLineDrafts,
  botItemOtherDraftsScope
} from '@/components/bots/items/questions/bot-item-other-drafts'
import {
  botItemClearDeliveredSkippedLines,
  botItemSkippedLinesScope
} from '@/components/bots/items/questions/use-bot-item-skipped-lines'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from './native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'
import {
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import { readNativeChatDraftCache, writeNativeChatDraftCache } from './native-chat-draft-views'

const localBotA: BotRef = { hostId: 'local', id: 'bot-a' }
const localBotB: BotRef = { hostId: 'local', id: 'bot-b' }
const localBotC: BotRef = { hostId: 'local', id: 'bot-c' }
const remoteBot: BotRef = { hostId: 'runtime:env%3A1', id: 'bot-r' }
const uid = 'item-uid-1'
const askId = 'e61'
const shape: BotItemQuestionShape = {
  body: '',
  decisions: [
    { question: 'Which ring?', replies: [] },
    { question: 'Notify channel?', replies: [] }
  ]
}

const legacyKey = (prefix: string, bot: BotRef, id = askId): string =>
  `${prefix}:${botRefKey(bot)}:${uid}:${id}`

const stored = (text: string, savedAt: number): StoredNativeChatComposerDraft => ({
  text,
  images: [],
  savedAt
})

const heldOld = '{"v":2,"lines":[{"question":"Which ring?","words":"A","images":[],"skills":[]}]}'
const heldNew =
  '{"v":2,"lines":[{"question":"Which ring?","words":"[Image #1] Canary","images":["/tmp/a.png"],"skills":[{"name":"deploy","path":"/skills/deploy/SKILL.md"}]}]}'
const otherDraft =
  '{"v":1,"lines":[{"question":"Which ring?","words":"Hold Monday","checked":["us-west"]}]}'
const skippedDraft = '{"v":1,"lines":[{"question":"Notify channel?","skipped":true}]}'

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it('reads legacy question drafts across local, remote, and reassigned bots', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const legacyHeldB = legacyKey('bot-item-answers', localBotB)
  storage.drafts.set(legacyKey('bot-item-answers', localBotA), stored(heldOld, 100))
  storage.drafts.set(legacyHeldB, stored(heldNew, 200))
  storage.drafts.set(legacyKey('bot-item-other', remoteBot), stored(otherDraft, 150))
  storage.drafts.set(legacyKey('bot-item-skipped', localBotA), stored(skippedDraft, 120))
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()

  const canonicalHeld = botItemHeldAnswersScope(localBotC, uid, askId)
  const canonicalOther = botItemOtherDraftsScope(remoteBot, uid, askId)
  const canonicalSkipped = botItemSkippedLinesScope(localBotC, uid, askId)
  expect(readNativeChatDraftCache(canonicalHeld)).toBe(heldNew)
  expect(readNativeChatDraftCache(canonicalOther)).toBe(otherDraft)
  expect(readNativeChatDraftCache(canonicalSkipped)).toBe(skippedDraft)
  expect(storage.drafts.has(canonicalHeld)).toBe(false)
  expect(storage.drafts.get(legacyHeldB)?.text).toBe(heldNew)
})

it('clears legacy keys on delivery and before canonical on coexistence clear', async () => {
  const base = createMemoryNativeChatComposerDraftStorage()
  base.drafts.set(legacyKey('bot-item-answers', localBotA), stored(heldOld, 100))
  base.drafts.set(legacyKey('bot-item-answers', localBotB), stored(heldNew, 200))
  base.drafts.set(legacyKey('bot-item-other', localBotA), stored(otherDraft, 150))
  base.drafts.set(legacyKey('bot-item-skipped', localBotA), stored(skippedDraft, 120))
  setNativeChatComposerDraftStorageForTests(base)
  await hydrateNativeChatComposerDrafts()

  const intent = { askId, shape, answers: ['Canary', null] }
  const canonicalHeld = botItemHeldAnswersScope(localBotA, uid, askId)
  const canonicalOther = botItemOtherDraftsScope(localBotA, uid, askId)
  const canonicalSkipped = botItemSkippedLinesScope(localBotA, uid, askId)
  botItemClearDeliveredAnswers(canonicalHeld, intent)
  botItemClearDeliveredLineDrafts(canonicalOther, intent)
  botItemClearDeliveredSkippedLines(canonicalSkipped, intent, [1])
  await nativeChatComposerDraftWritesSettled()

  expect(base.drafts.size).toBe(0)
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(base)
  await hydrateNativeChatComposerDrafts()
  expect(readNativeChatDraftCache(canonicalHeld)).toBe('')
  expect(readNativeChatDraftCache(canonicalOther)).toBe('')
  expect(readNativeChatDraftCache(canonicalSkipped)).toBe('')

  // Coexistence: crashing after the first removal must never leave legacy behind without canonical.
  clearNativeChatComposerDraftsForTests()
  const crashStore = createMemoryNativeChatComposerDraftStorage()
  const legacyOther = legacyKey('bot-item-other', localBotA)
  let crashAfterFirstRemove = false
  let firstRemoveDone = false
  const storage = {
    ...crashStore,
    remove: (keys: readonly string[], receipts?: readonly string[]) => {
      if (crashAfterFirstRemove && firstRemoveDone) {
        return Promise.reject(new DOMException('aborted', 'AbortError'))
      }
      firstRemoveDone = crashAfterFirstRemove
      return crashStore.remove(keys, receipts)
    }
  }
  crashStore.drafts.set(legacyOther, stored(otherDraft, 100))
  crashStore.drafts.set(canonicalOther, stored('canonical-newer', 200))
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()

  expect(readNativeChatDraftCache(canonicalOther)).toBe('canonical-newer')
  writeNativeChatDraftCache(canonicalOther, 'queued-deferred-edit')
  crashAfterFirstRemove = true
  writeNativeChatDraftCache(canonicalOther, '')
  await nativeChatComposerDraftWritesSettled()

  clearNativeChatComposerDraftsForTests()
  crashAfterFirstRemove = false
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  expect(crashStore.drafts.has(legacyOther)).toBe(false)
  expect(readNativeChatDraftCache(canonicalOther)).toBe('canonical-newer')
})

it('keeps legacy drafts when canonical writes fail and retires after commit', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const legacyOther = legacyKey('bot-item-other', localBotA)
  const canonicalOther = botItemOtherDraftsScope(localBotA, uid, askId)
  storage.drafts.set(legacyOther, stored(otherDraft, 100))
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()

  storage.refuseWrites = true
  writeNativeChatDraftCache(canonicalOther, 'edited-other')
  flushNativeChatComposerDrafts()
  expect(await nativeChatComposerDraftWritesSettled()).toBe(false)
  expect(storage.drafts.get(legacyOther)?.text).toBe(otherDraft)
  expect(storage.drafts.has(canonicalOther)).toBe(false)

  storage.refuseWrites = false
  flushNativeChatComposerDrafts()
  expect(await nativeChatComposerDraftWritesSettled()).toBe(true)
  expect(storage.drafts.get(canonicalOther)?.text).toBe('edited-other')
  expect(storage.drafts.has(legacyOther)).toBe(false)
})

it('wakes canonical listeners on late load and handles pre-hydration clears', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const canonicalLate = botItemOtherDraftsScope(localBotA, uid, 'e70')
  storage.drafts.set(legacyKey('bot-item-other', localBotA, 'e70'), stored(otherDraft, 100))
  setNativeChatComposerDraftStorageForTests(storage)

  let observed = ''
  const stop = subscribeToNativeChatComposerDraft(canonicalLate, () => {
    observed = readNativeChatDraftCache(canonicalLate)
  })
  await hydrateNativeChatComposerDrafts()
  stop()
  expect(observed).toBe(otherDraft)

  clearNativeChatComposerDraftsForTests()
  const base = createMemoryNativeChatComposerDraftStorage()
  const gate = Promise.withResolvers<void>()
  const delayed = {
    ...base,
    loadAll: async (receipts?: Map<string, number>) => {
      await gate.promise
      return base.loadAll(receipts)
    }
  }
  const legacyCleared = legacyKey('bot-item-other', localBotA, 'e71')
  const canonicalCleared = botItemOtherDraftsScope(localBotA, uid, 'e71')
  const canonicalUntouched = botItemOtherDraftsScope(localBotA, uid, 'e72')
  base.drafts.set(legacyCleared, stored(otherDraft, 100))
  base.drafts.set(canonicalUntouched, stored('stored-canonical', 200))
  setNativeChatComposerDraftStorageForTests(delayed)

  const loading = hydrateNativeChatComposerDrafts()
  writeNativeChatDraftCache(canonicalCleared, 'typed-before-load')
  writeNativeChatDraftCache(canonicalCleared, '')
  updateNativeChatComposerDraft(canonicalUntouched, { text: '' }, 'immediate')
  gate.resolve()
  await loading
  await nativeChatComposerDraftWritesSettled()

  expect(readNativeChatDraftCache(canonicalCleared)).toBe('')
  expect(base.drafts.has(legacyCleared)).toBe(false)
  expect(readNativeChatDraftCache(canonicalUntouched)).toBe('stored-canonical')
  expect(base.drafts.get(canonicalUntouched)?.text).toBe('stored-canonical')
})
