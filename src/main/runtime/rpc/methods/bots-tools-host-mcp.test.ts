import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import * as botHome from '../../../bots/bot-home'
import { cliWithLaunchTools } from '../../../bots/bot-launch-tools'
import type { BotToolsCli } from '../../../bots/bot-tools-host'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { botToolsHome } from './bots-tools'
import { BOT_TOOLS_HOST_MCP_METHODS } from './bots-tools-host-mcp'

const [setHostMcpServers] = BOT_TOOLS_HOST_MCP_METHODS
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only id, folder and hostMcpServers.
const BOT = { id: 'scout', folder: 'scout', hostMcpServers: undefined } as unknown as Bot

function contextFor(caller: RpcContext['caller'], initial: Bot = BOT) {
  const update = vi.fn(async (_id: string, edit: (bot: Bot) => Partial<Bot>) => ({
    ...initial,
    ...edit(initial)
  }))
  const runtime = { bots: { assertEnabled: () => {}, list: () => [initial], update } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.bots and caller.
  return { update, context: { runtime, caller } as unknown as RpcContext }
}

afterEach(() => {
  botToolRelay.close()
  vi.restoreAllMocks()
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

  it('never restores a revoked host MCP relay grant from a stale bot snapshot or pre-revocation home', async () => {
    const botsRoot = join(tmpdir(), 'orca-test-bots-root')
    vi.spyOn(botHome, 'botsRootFolder').mockReturnValue(botsRoot)
    const botFolder = join(botsRoot, 'orca-test-bot-scout')
    const hostFolder = join(tmpdir(), 'orca-test-host-mcp')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome reads only id, agent, folder and hostMcpServers.
    let liveBot = {
      id: 'scout',
      agent: 'grok',
      folder: 'orca-test-bot-scout',
      hostMcpServers: true
    } as unknown as Bot
    const staleBot = liveBot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome and setHostMcpServers read only runtime.bots.
    const runtime = {
      bots: {
        assertEnabled: () => {},
        list: () => [liveBot],
        update: vi.fn(async (_id: string, edit: (bot: Bot) => Partial<Bot>) => {
          liveBot = { ...liveBot, ...edit(liveBot) }
          return liveBot
        })
      }
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.bots and caller.
    const context = { runtime, caller: { kind: 'desktop' } } as unknown as RpcContext

    // Existing live token with host MCP reach before disable.
    const existing = await botToolRelay.grant(liveBot.id, { bot: botFolder, host: hostFolder })
    expect(botToolRelay.kept.of(existing.token)?.folders.host).toBeDefined()

    // Case 1: home captured BEFORE disable, cliWithLaunchTools runs AFTER disable.
    const preDisableHome = await botToolsHome(runtime, staleBot)
    expect(preDisableHome.hostMcpServers).toBe(true)

    await setHostMcpServers!.handler({ botId: liveBot.id, enabled: false }, context)
    expect(botToolRelay.kept.of(existing.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(liveBot.id)).toBe(true)

    const asCodexCli = (home: typeof preDisableHome): BotToolsCli => ({
      ...home,
      agent: 'codex',
      command: 'codex',
      prefixArgs: [],
      env: {},
      accountHome: null
    })

    await cliWithLaunchTools(asCodexCli(preDisableHome), [])
    expect(botToolRelay.kept.of(existing.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(liveBot.id)).toBe(true)

    // Case 2: stale Bot captured before async work, botToolsHome + cliWithLaunchTools run AFTER disable.
    const postDisableHome = await botToolsHome(runtime, staleBot)
    expect(postDisableHome.hostMcpServers).toBe(false)
    await cliWithLaunchTools(asCodexCli(postDisableHome), [])
    expect(botToolRelay.kept.of(existing.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.isHostRevoked(liveBot.id)).toBe(true)
  })
})
