import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useMobilePrAiTriage } from './use-mobile-pr-ai-triage'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-haptics', () => ({
  notificationAsync: vi.fn().mockResolvedValue(undefined),
  impactAsync: vi.fn().mockResolvedValue(undefined),
  selectionAsync: vi.fn().mockResolvedValue(undefined),
  performAndroidHapticsAsync: vi.fn().mockResolvedValue(undefined),
  AndroidHaptics: {},
  NotificationFeedbackType: {},
  ImpactFeedbackStyle: {}
}))

// A branch switch changes the PR under the mounted hook; the last PR's launch feedback must stay behind.
it("keeps one PR's triage notice and busy state off the next PR", async () => {
  let triage!: ReturnType<typeof useMobilePrAiTriage>
  const Screen = ({ scopeKey }: { scopeKey: string }) => {
    triage = useMobilePrAiTriage({
      client: null,
      connState: 'disconnected',
      worktreeId: 'wt-a',
      workspaceLabel: null,
      hostCapabilities: [],
      hostStatusPending: false,
      hostStatusReadable: true,
      scopeKey
    })
    return null
  }
  let screen!: ReturnType<typeof create>
  act(() => {
    screen = create(createElement(Screen, { scopeKey: 'pr-1' }))
  })
  await act(async () => {
    await triage.launch('fix-checks', () => 'prompt')
  })
  expect(triage.noticeFor('fix-checks').error).toBeTruthy()

  act(() => screen.update(createElement(Screen, { scopeKey: 'pr-2' })))
  expect(triage.noticeFor('fix-checks').error).toBeNull()

  act(() => screen.update(createElement(Screen, { scopeKey: 'pr-1' })))
  expect(triage.noticeFor('fix-checks').error).toBeTruthy()
  act(() => screen.unmount())
})
