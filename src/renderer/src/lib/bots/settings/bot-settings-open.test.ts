import { afterEach, expect, it, vi } from 'vitest'
import { findSettingsBot } from './bot-settings-open'
import { botSettingsKey } from './bot-settings-place'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

const box = toRuntimeExecutionHostId('box')
type Ref = { id: string; hostId: ExecutionHostId }
const local: Ref = { id: 'bot-1', hostId: LOCAL_EXECUTION_HOST_ID }
const paired: Ref = { id: 'bot-1', hostId: box }
type ActiveHost = { activeWorkspaceExecutionHostId: ExecutionHostId | null }
const state = vi.hoisted((): ActiveHost => ({ activeWorkspaceExecutionHostId: null }))

vi.mock('@/lib/bot-catalog', () => ({ readBots: () => [local, paired], openBotHome: () => false }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))

afterEach(() => {
  state.activeWorkspaceExecutionHostId = null
})

it("never resolves a paired server's bot to this computer's bot of the same id", () => {
  expect(findSettingsBot(paired)).toBe(paired)
  expect(findSettingsBot(local)).toBe(local)
  expect(botSettingsKey(paired)).not.toBe(botSettingsKey(local))

  state.activeWorkspaceExecutionHostId = box
  expect(findSettingsBot('bot-1')).toBe(paired)
})
