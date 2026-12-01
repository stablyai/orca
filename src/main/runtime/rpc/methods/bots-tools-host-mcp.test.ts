import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { cliWithLaunchTools } from '../../../bots/bot-launch-tools'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { BOT_TOOLS_HOST_MCP_METHODS } from './bots-tools-host-mcp'
import { botToolsHome } from './bots-tools'

const [setHostMcpServers] = BOT_TOOLS_HOST_MCP_METHODS
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only id, folder and hostMcpServers.
const BOT = { id: 'scout', folder: 'scout', hostMcpServers: undefined } as unknown as Bot

function contextFor(caller: RpcContext['caller'], initial: Bot = BOT) {
  let current = initial
  const update = vi.fn(async (_id: string, edit: (bot: Bot) => Partial<Bot>) => {
    current = { ...current, ...edit(current) }
    return current
  })
  const runtime = { bots: { assertEnabled: () => {}, list: () => [current], update } }
  return {
    update,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome reads only runtime.bots.list.
    runtime: runtime as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.bots and caller.
    context: { runtime, caller } as unknown as RpcContext
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  botToolRelay.close()
})

describe('bots.tools.setHostMcpServers', () => {
  it('refuses any agent’s CLI, so a bot never grants itself the host’s servers', async () => {
    for (const caller of [
      { kind: 'local-cli' as const },
      { kind: 'paired-device' as const, deviceId: 'd', agent: true as const },
      undefined
    ]) {
      const { context, update } = contextFor(caller)
      await expect(
        setHostMcpServers!.handler({ botId: BOT.id, enabled: true }, context)
      ).rejects.toThrow('Change which servers a bot gets in Orca.')
      expect(update).not.toHaveBeenCalled()
    }
    const { context, update } = contextFor({ kind: 'desktop' })
    await expect(
      setHostMcpServers!.handler({ botId: BOT.id, enabled: true }, context)
    ).resolves.toEqual({ hostMcpServers: true })
    expect(update).toHaveBeenCalledOnce()
  })

  it('revokes live host MCP relay access immediately when disabled', async () => {
    const revokeSpy = vi.spyOn(botToolRelay, 'revokeHostMcp').mockResolvedValue()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only id, folder and hostMcpServers.
    const opted = { ...BOT, hostMcpServers: true } as unknown as Bot
    const { context } = contextFor({ kind: 'desktop' }, opted)
    await expect(
      setHostMcpServers!.handler({ botId: BOT.id, enabled: false }, context)
    ).resolves.toEqual({ hostMcpServers: false })
    expect(revokeSpy).toHaveBeenCalledOnce()
    expect(revokeSpy.mock.calls[0]?.[0]).toBe(BOT.id)
  })

  it('does not let a stale bot snapshot restore a revoked host MCP relay grant', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome reads only id, folder, agent and hostMcpServers.
    const staleBot = { ...BOT, agent: 'pi', hostMcpServers: true } as unknown as Bot
    const { runtime, context } = contextFor({ kind: 'desktop' }, staleBot)
    const initial = await botToolRelay.grant(staleBot.id, { bot: '/bot', host: '/host' })
    expect(botToolRelay.kept.of(initial.token)?.folders.host).toBeDefined()

    // Simulate disabling host MCP before botToolsHome runs (e.g. during scrubBotToolSecrets / connectOwnedBotTool).
    await setHostMcpServers!.handler({ botId: staleBot.id, enabled: false }, context)
    expect(botToolRelay.kept.of(initial.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(staleBot.id)).toBe(true)

    const homeAfterDisable = await botToolsHome(runtime, staleBot)
    expect(homeAfterDisable.hostMcpServers).toBe(false)
    await cliWithLaunchTools(
      {
        ...homeAfterDisable,
        agent: 'claude',
        command: 'claude',
        prefixArgs: [],
        env: {},
        accountHome: null
      },
      []
    )
    expect(botToolRelay.kept.of(initial.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(staleBot.id)).toBe(true)

    // Simulate disabling host MCP after botToolsHome runs but before cliWithLaunchTools grants.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome reads only id, folder, agent and hostMcpServers.
    const secondBot = {
      id: 'scout-2',
      folder: 'scout-2',
      agent: 'pi',
      hostMcpServers: true
    } as unknown as Bot
    const second = contextFor({ kind: 'desktop' }, secondBot)
    const secondGrant = await botToolRelay.grant(secondBot.id, { bot: '/bot-2', host: '/host' })
    const homeBeforeDisable = await botToolsHome(second.runtime, secondBot)
    expect(homeBeforeDisable.hostMcpServers).toBe(true)

    await setHostMcpServers!.handler({ botId: secondBot.id, enabled: false }, second.context)
    expect(botToolRelay.kept.of(secondGrant.token)?.folders.host).toBeUndefined()

    await cliWithLaunchTools(
      {
        ...homeBeforeDisable,
        agent: 'claude',
        command: 'claude',
        prefixArgs: [],
        env: {},
        accountHome: null
      },
      []
    )
    expect(botToolRelay.kept.of(secondGrant.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(secondBot.id)).toBe(true)
  })
})
