import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '../../../../../../shared/bots/core/bot.test-fixture'
import { cliWithLaunchTools } from '../../../../../bots/tools/bot-launch-tools'
import type { BotToolsCli } from '../../../../../bots/tools/bot-tools-host'
import { botToolsEpoch } from '../../../../../bots/tools/bot-tools-revision'
import { botToolRelay } from '../../../../../bots/tool-relay/bot-tool-relay'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import * as hostListFolder from '../../../../../mcp-servers/mcp-host-list-folder'
import { setMcpUseInAllBots } from '../../../../../mcp-servers/mcp-host-list'
import { MCP_SERVER_METHODS } from '../../mcp-servers/mcp-servers'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import { botToolsHome } from './bots-tools'
import { BOT_TOOLS_HOST_MCP_METHODS } from './host-mcp'

const [setHostMcpServers] = BOT_TOOLS_HOST_MCP_METHODS
const setUseInAllBots = MCP_SERVER_METHODS.find(
  (method) => method.name === 'mcpServers.setUseInAllBots'
)
const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only id, folder and hostMcpServers.
const BOT = { id: 'scout', folder: 'scout', hostMcpServers: undefined } as unknown as Bot

function contextFor(caller: RpcContext['caller'], initial: Bot | Bot[] = BOT) {
  const bots = Array.isArray(initial) ? [...initial] : [initial]
  const notifyBotsChanged = vi.fn()
  const notifyMcpServersChanged = vi.fn()
  const update = vi.fn(async (id: string, edit: (bot: Bot) => Partial<Bot>) => {
    const index = bots.findIndex((entry) => entry.id === id)
    const current = bots[index] ?? bots[0]!
    const next = { ...current, ...edit(current) }
    if (index !== -1) {
      bots[index] = next
    }
    return next
  })
  const runtime = {
    parts: {
      bots: {
        records: { assertEnabled: () => {}, list: () => bots, update },
        notifyBotsChanged
      },
      events: { notifyMcpServersChanged }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.parts.bots.records and caller.
  return {
    bots,
    update,
    notifyBotsChanged,
    notifyMcpServersChanged,
    context: { runtime, caller } as unknown as RpcContext
  }
}

afterEach(() => {
  botToolRelay.close()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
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
    ).resolves.toEqual({ hostMcpServers: true, hostMcpServersSource: 'bot' })
    expect(update).toHaveBeenCalledOnce()
  })

  it('never restores a revoked host MCP relay grant from a stale bot snapshot or pre-revocation home', async () => {
    const botFolder = join(tmpdir(), 'orca-test-bot-scout')
    const hostFolder = join(tmpdir(), 'orca-test-host-mcp')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome reads only id, agent, folder and hostMcpServers.
    let liveBot = {
      id: 'scout',
      agent: 'grok',
      folder: botFolder,
      hostMcpServers: true
    } as unknown as Bot
    const staleBot = liveBot
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botToolsHome and setHostMcpServers read only runtime.parts.bots.records.
    const runtime = {
      parts: {
        bots: {
          records: {
            assertEnabled: () => {},
            list: () => [liveBot],
            update: vi.fn(async (_id: string, edit: (bot: Bot) => Partial<Bot>) => {
              liveBot = { ...liveBot, ...edit(liveBot) }
              return liveBot
            })
          }
        }
      }
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only runtime.parts.bots.records and caller.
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

  it('stores explicit false opt-out and clears override on null to inherit host default', async () => {
    const hostFolder = tempDir('mcp-host-rpc-')
    vi.spyOn(hostListFolder, 'mcpHostListFolder').mockReturnValue(hostFolder)
    await setMcpUseInAllBots(true, hostFolder)

    const liveBot = makeTestBot({
      id: 'scout-override',
      folder: tempDir('bot-scout-override-'),
      hostMcpServers: undefined
    })
    const { bots, context } = contextFor({ kind: 'desktop' }, liveBot)

    // Opt out while host default is ON: stores explicit false, wins over host default.
    await expect(
      setHostMcpServers!.handler({ botId: liveBot.id, enabled: false }, context)
    ).resolves.toEqual({ hostMcpServers: false, hostMcpServersSource: 'bot' })
    expect(bots[0]!.hostMcpServers).toBe(false)

    // Reset to default (null): clears override back to undefined, inherits host default ON.
    await expect(
      setHostMcpServers!.handler({ botId: liveBot.id, enabled: null }, context)
    ).resolves.toEqual({ hostMcpServers: true, hostMcpServersSource: 'hostDefault' })
    expect(bots[0]!.hostMcpServers).toBeUndefined()
  })
})

describe('mcpServers.setUseInAllBots', () => {
  it('refuses agent CLIs and updates only inheriting bots on host default toggle', async () => {
    const hostFolder = tempDir('mcp-host-all-bots-')
    vi.spyOn(hostListFolder, 'mcpHostListFolder').mockReturnValue(hostFolder)
    const botInherited = makeTestBot({
      id: 'inherited',
      folder: tempDir('bot-inherited-'),
      hostMcpServers: undefined
    })
    const botExplicitOn = makeTestBot({
      id: 'explicit-on',
      folder: tempDir('bot-explicit-on-'),
      hostMcpServers: true
    })
    const botExplicitOff = makeTestBot({
      id: 'explicit-off',
      folder: tempDir('bot-explicit-off-'),
      hostMcpServers: false
    })
    expect(setUseInAllBots).toBeDefined()

    const refusedCallers: RpcContext['caller'][] = [
      { kind: 'local-cli' },
      { kind: 'paired-device', deviceId: 'd', agent: true },
      undefined
    ]
    for (const caller of refusedCallers) {
      const { context } = contextFor(caller, [botInherited, botExplicitOn, botExplicitOff])
      await expect(setUseInAllBots!.handler({ enabled: true }, context)).rejects.toThrow(
        'Change which servers bots get in Orca.'
      )
    }

    const { context: desktopContext, notifyBotsChanged } = contextFor({ kind: 'desktop' }, [
      botInherited,
      botExplicitOn,
      botExplicitOff
    ])
    const beforeInheritedEpoch = botToolsEpoch(botHomeFolder(botInherited))
    const beforeExplicitOnEpoch = botToolsEpoch(botHomeFolder(botExplicitOn))
    const beforeExplicitOffEpoch = botToolsEpoch(botHomeFolder(botExplicitOff))

    await expect(setUseInAllBots!.handler({ enabled: true }, desktopContext)).resolves.toEqual({
      useInAllBots: true
    })
    expect(botToolsEpoch(botHomeFolder(botInherited))).toBe(beforeInheritedEpoch + 1)
    expect(botToolsEpoch(botHomeFolder(botExplicitOn))).toBe(beforeExplicitOnEpoch)
    expect(botToolsEpoch(botHomeFolder(botExplicitOff))).toBe(beforeExplicitOffEpoch)
    expect(notifyBotsChanged).toHaveBeenCalledWith({ kinds: ['settings'] })

    // Grant host MCP tokens to both inheriting and explicit-on bots, then turn host default OFF.
    const inheritedGrant = await botToolRelay.grant(botInherited.id, {
      bot: botInherited.folder,
      host: hostFolder
    })
    const explicitGrant = await botToolRelay.grant(botExplicitOn.id, {
      bot: botExplicitOn.folder,
      host: hostFolder
    })
    await expect(setUseInAllBots!.handler({ enabled: false }, desktopContext)).resolves.toEqual({
      useInAllBots: false
    })
    expect(botToolRelay.kept.of(inheritedGrant.token)?.folders.host).toBeUndefined()
    expect(botToolRelay.kept.of(explicitGrant.token)?.folders.host).toBe(hostFolder)
  })
})
