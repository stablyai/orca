// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  BOTS_GROUP_KEY,
  getBotGroupOpenKey,
  getLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { selectOpenBotGroupId, toggleBotGroupOpen } from './bot-sidebar-open-group'

const saveUi = vi.fn(async (_updates: { collapsedGroups?: string[] }) => {})
const OTHER_FOLDS = [BOTS_GROUP_KEY, getLineageGroupKey('folder::fw-triage'), 'project-group:work']

beforeEach(() => {
  saveUi.mockClear()
  Reflect.set(window, 'api', { ui: { set: saveUi } })
  useAppStore.setState({ collapsedGroups: new Set(OTHER_FOLDS) })
})

afterEach(() => {
  Reflect.deleteProperty(window, 'api')
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const saved = (): string[] => [...(saveUi.mock.lastCall?.[0].collapsedGroups ?? [])].sort()
const openId = (): string | null => selectOpenBotGroupId(useAppStore.getState())

it("saves one open group with the sidebar's folds, and never drops the other folds", () => {
  toggleBotGroupOpen('local/research')
  toggleBotGroupOpen('local/release')
  expect(saved()).toEqual([...OTHER_FOLDS, getBotGroupOpenKey('local/release')].sort())

  // A restart hydrates the saved list itself.
  useAppStore.setState({ collapsedGroups: new Set(saved()) })
  expect(openId()).toBe('local/release')

  toggleBotGroupOpen('local/release')
  expect(openId()).toBeNull()
  expect(saved()).toEqual([...OTHER_FOLDS].sort())
})
