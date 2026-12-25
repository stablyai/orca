// @vitest-environment happy-dom

import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, it, expect } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { refreshBotDingTalk } from '@/lib/bot-dingtalk-state'
import { newBotMembers } from '../../../../../shared/bots/bot-access-request'
import { empty } from '../connectors/bot-connectors-host-fixture'
import { foundAsMember } from '../../../../../shared/bots/bot-people-found'
import { BotWhoCanAskPage } from '../settings-view/BotWhoCanAskPage'
import { useDingTalkPeople } from './use-dingtalk-people'

const original = window.api
const clientId = 'chat-app'
const bot = { ...empty, dingtalkApp: { clientId } }

afterEach(() => {
  cleanup()
  Reflect.set(window, 'api', original)
})

it('lists the owner of a DingTalk-only bot and grants access only to the resolved account', async () => {
  const app = {
    botId: bot.id,
    clientId,
    connection: 'connected',
    ownerStaffId: 'owner-private',
    ownerName: 'Lin Chen'
  }
  const call = async ({ method, params }: { method: string; params?: { query: string } }) => {
    if (method === 'bots.dingtalk.state') {
      return { ok: true, result: { ok: true, value: [app] } }
    }
    if (method === 'bots.dingtalk.people') {
      const people = params?.query === '林夏' ? [{ staffId: 'account-7', name: '林夏' }] : []
      return { ok: true, result: { ok: true, value: { people } } }
    }
    return { ok: false, error: { code: 'runtime_error', message: method } }
  }
  Reflect.set(window, 'api', { ...original, runtime: { call } })
  await refreshBotDingTalk(bot.hostId)
  const { container } = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotWhoCanAskPage bot={bot} />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  expect(await screen.findByText('Lin Chen')).toBeDefined()
  expect(container.textContent).not.toContain('owner-private')
  const { result } = renderHook(() => useDingTalkPeople(bot))
  const select = async (name: string) => {
    const service = result.current
    const found = await service.search(name)
    if (!found.ok) {
      throw new Error(found.error)
    }
    return newBotMembers(
      bot.members,
      found.value.members.map((entry) => foundAsMember(entry, service.stamp)),
      service
    )
  }
  expect(await select('not an account')).toEqual([])
  expect(await select('林夏')).toEqual([
    { id: 'account-7', name: '林夏', source: 'dingtalk', workspaceId: 'chat-app' }
  ])
})
