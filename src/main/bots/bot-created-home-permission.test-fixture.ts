// Security cases share the real Home persistence, native host and updateBot harness.
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { botHome } from '../../shared/bots/bot-home-of'
import { setAgentFullAccessPolicy } from '../../shared/agent-launch/permissions/agent-full-access-policy'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { botChatSessions } from './bot-chat-session'

type PermissionSetup = () => Promise<{
  chats: ReturnType<typeof botChatSessions>
  host: StructuredAgentSessionHost
  bot: () => Bot
  updatePermission: (mode: Bot['permissionMode']) => Promise<void>
  setDefaultPermission: (mode: Bot['permissionMode']) => void
  beforeCloseReturns: (work: () => Promise<void>) => void
  beforeCreateReturns: (work: (sessionId: string) => Promise<void>) => void
  beforeHandover: (work: (sessionId: string) => void) => void
}>

export function registerCreatedHomePermissionCases(setup: PermissionSetup): void {
  it.each(['full-access', 'ask'] as const)(
    'never keeps Full access after the owner restores Ask during replacement (initial %s)',
    async (initial) => {
      const { chats, host, bot, updatePermission, beforeCloseReturns, beforeCreateReturns } =
        await setup()
      await updatePermission(initial)
      expect(host.deps.store.getRecord(HOST_TEST_SESSION)?.permissionMode).toBe(initial)
      beforeCloseReturns(async () => {
        await updatePermission('full-access')
      })
      beforeCreateReturns(async () => {
        await updatePermission('ask')
        expect(bot().permissionMode).toBe('ask')
        expect(host.deps.store.getRecord(HOST_TEST_SESSION)?.permissionMode).toBe('ask')
      })
      const replacement = await chats.reset('bot-1', 'owner')
      expect(botHome(bot(), 'owner')).toBe(replacement)
      expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('ask')
    }
  )

  it('still grants a stable saved Full access pin to the named replacement', async () => {
    const { chats, host, bot, updatePermission, beforeCreateReturns } = await setup()
    await updatePermission('full-access')
    beforeCreateReturns(async (sessionId) => {
      expect(host.deps.store.getRecord(sessionId)?.permissionMode).toBe('ask')
      expect(botHome(bot(), 'owner')).toBe(HOST_TEST_SESSION)
    })
    const replacement = await chats.reset('bot-1', 'owner')
    expect(botHome(bot(), 'owner')).toBe(replacement)
    expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('full-access')
  })

  it('records the actual default followed by a staged replacement', async () => {
    const { chats, host, bot, setDefaultPermission, updatePermission } = await setup()
    setDefaultPermission('full-access')
    await updatePermission(undefined)
    const replacement = await chats.reset('bot-1', 'owner')
    expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('full-access')
    expect(bot().homePermissionFollowed?.[replacement]).toBe('full-access')
  })

  it('never grants the replacement Full access when the team blocks it', async () => {
    const { chats, host, updatePermission, beforeCreateReturns } = await setup()
    await updatePermission('full-access')
    beforeCreateReturns(async () => {
      setAgentFullAccessPolicy(() => true)
    })
    const replacement = await chats.reset('bot-1', 'owner')
    expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('ask')
  })

  it('keeps a replacement at Ask when the actual permission mutation refuses', async () => {
    const { chats, host, bot, updatePermission, beforeHandover } = await setup()
    await updatePermission('full-access')
    const setOption = host.mutations.setOption.bind(host.mutations)
    vi.spyOn(host.mutations, 'setOption').mockImplementation((caller, params) =>
      setOption(
        caller,
        params.value === 'full-access' ? { ...params, value: 'invalid-permission-mode' } : params
      )
    )
    beforeHandover((sessionId) => {
      expect(host.deps.store.getRecord(sessionId)?.permissionMode).toBe('ask')
    })
    const replacement = await chats.reset('bot-1', 'owner')
    expect(botHome(bot(), 'owner')).toBe(replacement)
    expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('ask')
  })

  it('rechecks the owner pin changed during a grant before handing over Runs', async () => {
    const { chats, host, bot, updatePermission, beforeHandover } = await setup()
    await updatePermission('full-access')
    const setOption = host.mutations.setOption.bind(host.mutations)
    let update: Promise<void> | undefined
    vi.spyOn(host.mutations, 'setOption').mockImplementation((caller, params) => {
      if (params.value === 'full-access' && !update) {
        // The owner saves Ask now; its sync waits behind the staged grant, not vice versa.
        update = updatePermission('ask')
      }
      return setOption(caller, params)
    })
    beforeHandover((sessionId) => {
      expect(bot().permissionMode).toBe('ask')
      expect(host.deps.store.getRecord(sessionId)?.permissionMode).toBe('ask')
    })
    const replacement = await chats.reset('bot-1', 'owner')
    expect(update).toBeDefined()
    await update
    expect(host.deps.store.getRecord(replacement)?.permissionMode).toBe('ask')
  })

  it('stops reconciling oscillating pins rather than hand over under a stale grant', async () => {
    const { chats, host, bot, updatePermission, beforeHandover } = await setup()
    await updatePermission('full-access')
    const setOption = host.mutations.setOption.bind(host.mutations)
    const updates: Promise<void>[] = []
    vi.spyOn(host.mutations, 'setOption').mockImplementation((caller, params) => {
      if (updates.length < 3 && (params.value === 'full-access' || params.value === 'ask')) {
        updates.push(updatePermission(params.value === 'full-access' ? 'ask' : 'full-access'))
      }
      return setOption(caller, params)
    })
    beforeHandover(() => {
      throw new Error('unexpected handover')
    })
    await expect(chats.reset('bot-1', 'owner')).rejects.toThrow('bot_home_permission_changed')
    await Promise.all(updates)
    expect(updates).toHaveLength(3)
    const replacement = botHome(bot(), 'owner')
    expect(replacement).not.toBe(HOST_TEST_SESSION)
    expect(host.deps.store.getRecord(replacement!)?.permissionMode).toBe('ask')
  })
}
