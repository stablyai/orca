import { afterEach, expect, it, vi } from 'vitest'
import { findSettingsBot, openBotSettings, openBotWorkSettings } from './bot-settings-open'
import {
  botSettingsKey,
  readBotSettingsPlace,
  registerBotSettingsPanelLeave,
  setBotSettingsPlace
} from './bot-settings-place'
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
const openSettingsPage = vi.hoisted(() => vi.fn())
const state = vi.hoisted((): ActiveHost & Record<string, unknown> => ({
  activeWorkspaceExecutionHostId: null,
  openSettingsPage,
  openSettingsTarget: () => {},
  setRightSidebarTab: () => {},
  setRightSidebarOpen: () => {}
}))

vi.mock('@/lib/bot-catalog', () => ({ readBots: () => [local, paired], openBotHome: () => true }))
vi.mock('@/lib/workspace/ownership/route-bot-open', () => ({ routeBotOpen: () => false }))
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

// The editor holds a draft that conflicts with the file only while its page is open.
it('leaves an edited SOUL.md open until its page may go', async () => {
  const soul = { botKey: botSettingsKey(local), page: 'soul' as const }
  setBotSettingsPlace('panel', soul)
  let mayGo = false
  const unregister = registerBotSettingsPanelLeave(async () => mayGo)
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  openBotSettings(local, 'codeWork')
  openBotWorkSettings(local.hostId, 'codeWork')
  await settle()
  expect(readBotSettingsPlace('panel')).toBe(soul)
  expect(openSettingsPage).not.toHaveBeenCalled()

  mayGo = true
  openBotWorkSettings(local.hostId, 'codeWork')
  openBotSettings(local, 'codeWork')
  await settle()
  expect(readBotSettingsPlace('panel')).toMatchObject({ page: null, lit: 'codeWork' })
  expect(openSettingsPage).toHaveBeenCalledOnce()
  unregister()
  setBotSettingsPlace('panel', null)
})
