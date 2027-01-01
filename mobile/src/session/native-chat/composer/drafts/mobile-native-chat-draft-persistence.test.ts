import { expect, it, vi } from 'vitest'
import {
  loadMobileNativeChatDrafts,
  flushMobileNativeChatDraftSave,
  setMobileNativeChatDraftSource
} from './mobile-native-chat-draft-persistence'
import type { MobileNativeChatSavedDraft } from './mobile-native-chat-saved-drafts'

const disk = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => disk.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      disk.set(key, value)
    },
    removeItem: async (key: string) => {
      disk.delete(key)
    }
  }
}))

it('does not acknowledge a durable handoff when fitting discards the receiving draft', async () => {
  const drafts = new Map<string, MobileNativeChatSavedDraft>()
  const row = (text: string): MobileNativeChatSavedDraft => ({
    text,
    skills: [],
    images: [],
    files: [],
    inFlight: []
  })
  setMobileNativeChatDraftSource({
    saved: () => drafts,
    restore: () => {},
    move: () => {},
    held: () => []
  })
  await loadMobileNativeChatDrafts('paired', 'workspace')
  drafts.set('paired\0workspace\0first', row('first draft'))
  drafts.set('paired\0workspace\0reply', row('r'.repeat(1024 * 1024)))
  expect(
    await flushMobileNativeChatDraftSave(
      'paired\0workspace\0reply',
      drafts.get('paired\0workspace\0reply')!.text
    )
  ).toBe(false)
  drafts.set('paired\0workspace\0reply', row('recovered reply'))
  expect(
    await flushMobileNativeChatDraftSave(
      'paired\0workspace\0reply',
      drafts.get('paired\0workspace\0reply')!.text
    )
  ).toBe(true)
  expect([...disk.values()].join('')).toContain('recovered reply')
})
