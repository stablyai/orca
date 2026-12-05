// @vitest-environment happy-dom
// Look around is the owner's: a teammate's agent never asks its host for it, while an owned bot does.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { lookAroundEditorBot as owned } from '../settings/bots/look-around-editor.test-fixture'
import { useLookAroundFailing, useLookAroundStatus } from './use-look-around-status'

const asked = vi.hoisted((): string[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (target: unknown, method: string) => {
    asked.push(`${JSON.stringify(target)} ${method}`)
    return new Promise(() => {})
  }
}))

const TEAM_ENV = 'env-team'
/** A bot as its host's listing names it. */
function listedBy(environmentId: string, bot: Bot): Bot {
  const [stamped = bot] = stampBotHostEntries(toRuntimeExecutionHostId(environmentId), [bot])
  return stamped
}
const teammates = listedBy(TEAM_ENV, { ...owned, id: 'shared' })
let uninstall = (): void => {}

beforeEach(async () => {
  asked.length = 0
  Reflect.set(window, 'api', {
    sharedBotHosts: {
      list: async () => ({
        sharing: true,
        hosts: [
          {
            shareId: 'share-1',
            environmentId: TEAM_ENV,
            botId: teammates.id,
            botName: 'Helper',
            ownerName: 'Owner',
            link: 'live',
            holds: false,
            held: []
          }
        ],
        requests: []
      }),
      onChanged: () => () => {}
    }
  })
  await act(async () => {
    uninstall = installSharedBotHostCatalog()
  })
})
afterEach(() => {
  uninstall()
  Reflect.deleteProperty(window, 'api')
})

const lookAroundAsks = (): string[] => asked.filter((call) => call.includes('bots.lookAround.'))

function mount(bot: Bot) {
  return renderHook(() => [useLookAroundStatus(bot), useLookAroundFailing(bot)] as const)
}

it('never asks a teammate’s agent’s host for Look around, nor on its notices', async () => {
  const row = mount(teammates)
  const ownRow = mount(owned)
  await act(async () => {})
  const teamAsks = (): string[] => lookAroundAsks().filter((call) => call.includes(TEAM_ENV))
  // The owner's own bot is read; the teammate's agent is not.
  expect(lookAroundAsks().some((call) => call.endsWith('bots.lookAround.get'))).toBe(true)
  expect(teamAsks()).toEqual([])

  act(() => emitBotsChangedWindowEvent(teammates.hostId))
  await act(async () => {})

  expect(teamAsks()).toEqual([])
  expect(row.result.current).toEqual([null, 0])
  row.unmount()
  ownRow.unmount()
})
