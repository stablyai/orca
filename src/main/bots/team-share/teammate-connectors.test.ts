// A teammate's Connectors tab lists what the owner's lists: the rows come from the agent as
// `bots.list` gives it and from its tools and Composio sign-ins, each read through the real dispatcher.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotTools, BotToolProblem } from '../../../shared/bot-tools'
import type { ComposioConnection } from '../../../shared/composio/composio-apps'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { composioBotsOf } from '../../runtime/rpc/methods/bots-composio'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import type * as BotToolsHost from '../tools/bot-tools-host'
import type * as BotToolsFile from '../tools/bot-tools-file'
import type * as setupHomes from '../../composio/composio-setup-homes'
import { makeTestBot } from '../core/bot.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'

const ALL_RPC_METHODS = await loadAllRpcMethods()

// Setup Homes kept in a folder of the test's own, as a restart reads them back.
const homesFile = vi.hoisted(() => ({ path: '' }))
vi.mock('../../composio/composio-setup-homes', async (importOriginal) => {
  const real = await importOriginal<typeof setupHomes>()
  let kept: InstanceType<typeof real.ComposioSetupHomes> | null = null
  return {
    ...real,
    composioSetupHomes: () => (kept ??= new real.ComposioSetupHomes(() => homesFile.path)),
    restartSetupHomes: () => {
      kept = null
    }
  }
})
vi.mock('../tools/bot-tools-host', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolsHost>()),
  listBotTools: vi.fn(async (): Promise<BotTools> => ({
    agent: 'claude',
    own: [
      {
        name: 'vercel',
        detail: 'https://mcp.vercel.com/?key=k',
        remote: true,
        signIn: { state: 'signed-in', limited: false }
      }
    ],
    inherited: []
  })),
  botToolProblems: vi.fn(async (): Promise<Record<string, BotToolProblem>> => ({}))
}))
vi.mock('../tools/bot-tools-file', async (importOriginal) => ({
  ...(await importOriginal<typeof BotToolsFile>()),
  readBotToolServers: vi.fn(async () => [])
}))

const AGENT: Bot = makeTestBot({
  id: 'bot-shared',
  agent: 'claude',
  folderWorkspaceId: 'home-shared',
  members: [{ id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' }],
  slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'owner-user' },
  slackApps: [
    { appId: 'A1', teamId: 'T1', ownerUserId: 'owner-user' },
    { appId: 'A2', teamId: 'T2', ownerUserId: 'owner-user' }
  ],
  linear: { workspaceId: 'L1', workspaceName: 'Acme', urlKey: 'acme' },
  linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Acme', urlKey: 'acme' }],
  github: { removedInstallationIds: ['9'] },
  google: true
})
const SIGN_INS: ComposioConnection[] = [
  { id: 'c1', app: 'notion', name: 'Notion', status: 'active', label: 'owner@acme.dev' }
]
const device: BotShareDevice = {
  deviceId: 'share-device',
  scope: 'runtime',
  devicePublicKeyB64: '',
  pairedAt: 1,
  botId: AGENT.id,
  accountId: 'acct-mate'
}
const TEAMMATE = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY])

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

beforeEach(() => {
  runtime = new OrcaRuntimeService(fake({ getBots: () => [AGENT], getSettings: () => ({}) }))
  vi.spyOn(runtime.bots, 'list').mockReturnValue([AGENT])
  const composio = composioBotsOf(runtime)
  vi.spyOn(composio, 'connections').mockResolvedValue({
    connections: SIGN_INS,
    pending: [{ app: 'jira', url: 'https://connect.composio.dev/secret', startedAt: 1 }]
  })
  vi.spyOn(composio, 'status').mockResolvedValue({ key: 'ok', limit: null, added: true })
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function call(scope: RpcCallerScope, method: string, params: unknown): Promise<unknown> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: scope,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  if (!response.ok) {
    throw new Error(`${method}: ${response.error.message}`)
  }
  return response.result
}

it('never hands a teammate the link owner’s account, a sign-in link or a tool’s address', async () => {
  const seen = JSON.stringify([
    await call(TEAMMATE, 'bots.list', {}),
    await call(TEAMMATE, 'bots.tools.list', { botId: AGENT.id }),
    await call(TEAMMATE, 'bots.composio.connections', { botId: AGENT.id })
  ])
  expect(seen).not.toContain('owner-user')
  expect(seen).not.toContain('connect.composio.dev')
  expect(seen).not.toContain('mcp.vercel.com')
})

/** One teammate act, watched from the owner's side: his window, desktop and phones get nothing. */
async function ownerUntouchedBy(act: () => Promise<unknown>): Promise<void> {
  const probe = ownerWindowProbe(runtime, fake({}), 'folder:home-shared')
  try {
    await act()
    expect(probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')).toEqual([])
  } finally {
    probe.close()
  }
}

it('lets a teammate change the shared agent’s connectors as its owner does, and no other agent’s', async () => {
  const disconnect = vi.spyOn(composioBotsOf(runtime), 'disconnect').mockResolvedValue(undefined)
  await ownerUntouchedBy(() =>
    call(TEAMMATE, 'bots.composio.disconnect', { botId: AGENT.id, accountId: 'c1' })
  )
  expect(disconnect).toHaveBeenCalledWith(AGENT.id, 'c1')
  await expect(
    call(TEAMMATE, 'bots.composio.disconnect', { botId: 'owners-other-agent', accountId: 'c1' })
  ).rejects.toThrow()
  expect(disconnect).toHaveBeenCalledTimes(1)
})

/** Whether a teammate's call is refused at the door; null once it reaches its handler (whatever it answers). */
async function refusalOf(method: string, params: unknown): Promise<string | null> {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    {
      callerScope: TEAMMATE,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      caller: { kind: 'paired-device', deviceId: 'share-device' }
    }
  )
  const refused =
    !response.ok &&
    (response.error.code === 'forbidden' || response.error.message === 'method_not_found')
  return refused ? 'refused' : null
}

it('holds a teammate’s connector calls made as the owner’s to the shared agent', async () => {
  expect(await refusalOf('bots.googleSetup.read', { botId: 'owners-other-agent' })).toBe('refused')
  expect(await refusalOf('bots.googleSetup.read', { botId: AGENT.id })).toBeNull()
  expect(await refusalOf('google.bot.set', { botId: 'owners-other-agent', on: false })).toBe(
    'refused'
  )
  // A webhook of an agent this host doesn't share, and an agent's own token.
  expect(await refusalOf('webhooks.pause', { hookId: 'wh_0123456789abcdef', paused: true })).toBe(
    'refused'
  )
  expect(await refusalOf('bots.googleSetup.read', { botToken: 'agent-token' })).toBe('refused')
  // Account-wide actions reach the owner's other agents too, so they stay his, even named for this one.
  for (const method of [
    'bots.slack.saveGrant',
    'bots.slack.forgetGrant',
    'bots.connect.start',
    'bots.connect.wait',
    'bots.connect.cancel',
    'bots.connect.redeem',
    'bots.linear.unlink',
    'bots.github.unlink',
    'bots.composio.removeKey',
    'bots.composio.setKey',
    'google.client.import',
    'google.client.export',
    'bots.linear.setDefaultBot',
    'bots.github.setDefaultBot'
  ]) {
    expect([method, await refusalOf(method, { botId: AGENT.id })]).toEqual([method, 'refused'])
  }
  // Linear member lookup stays bounded to the shared agent's own Linear workspaces.
  expect(
    await refusalOf('bots.linear.members', { workspaceId: 'owners-other-linear', query: 'a' })
  ).toBe('refused')
  expect(await refusalOf('bots.linear.members', { workspaceId: 'L1', query: 'a' })).toBeNull()
})

it('holds a teammate’s Slack member lookup to the shared agent’s own Slack workspaces', async () => {
  expect(
    await refusalOf('bots.slack.members', { botId: AGENT.id, teamId: 'T-OTHER', query: 'a' })
  ).toBe('refused')
  for (const teamId of ['T1', 'T2', undefined]) {
    expect(
      await refusalOf('bots.slack.members', { botId: AGENT.id, teamId, query: 'a' })
    ).toBeNull()
  }
})

it('refuses a teammate’s bots.update changes to Who can ask removals, mirrors, or connector bindings', async () => {
  const updateSpy = vi.spyOn(runtime.bots, 'update')
  const forbidden: Record<string, unknown>[] = [
    { removeMember: { id: 'U1', source: 'slack' } },
    { removeMembers: [{ id: 'U1', source: 'slack' }] },
    { slackMirror: true },
    { slack: { appId: 'A1', teamId: 'T-OTHER' } },
    { slackApps: [{ appId: 'A1', teamId: 'T-OTHER' }] },
    { linear: { workspaceId: 'W-OTHER', workspaceName: 'Other' } },
    { linearWorkspaces: [{ workspaceId: 'W-OTHER', workspaceName: 'Other' }] },
    { github: { removedInstallationIds: [] } },
    { discordServers: [{ guildId: '123456789012345678', guildName: 'Other' }] },
    { larkApps: [{ appId: 'L1', region: 'lark' }] }
  ]
  for (const updates of forbidden) {
    await expect(call(TEAMMATE, 'bots.update', { botId: AGENT.id, updates })).rejects.toThrow(
      /Only (?:the|your) owner/
    )
  }
  await expect(
    call(TEAMMATE, 'bots.update', {
      botId: AGENT.id,
      updates: {
        setLarkGroupRegexTrigger: {
          appId: 'cli_a1b2c3d4e5f60001',
          chatId: 'oc_grp_1',
          rule: { enabled: true, pattern: '^告警' }
        }
      }
    })
  ).rejects.toThrow(/Only (?:the|your) owner/)
  expect(updateSpy).not.toHaveBeenCalled()
})

it('refuses agent CLI callers from mutating Feishu/Lark group regex triggers and hides rules from teammates', async () => {
  const withLark: Bot = {
    ...AGENT,
    larkApps: [{ appId: 'cli_a1b2c3d4e5f60001', region: 'feishu' }],
    larkGroupRegexTriggers: [
      {
        appId: 'cli_a1b2c3d4e5f60001',
        chatId: 'oc_grp_secret',
        chatName: 'Secret Oncall',
        enabled: true,
        pattern: '^告警'
      }
    ]
  }
  vi.spyOn(runtime.bots, 'list').mockReturnValue([withLark])
  const listed = JSON.stringify(await call(TEAMMATE, 'bots.list', {}))
  expect(listed).not.toContain('oc_grp_secret')
  expect(listed).not.toContain('larkGroupRegexTriggers')

  const agentResp = await dispatcher.dispatch(
    {
      id: 'r-agent',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60001',
            chatId: 'oc_grp_secret',
            rule: null
          }
        }
      }
    },
    {
      caller: { kind: 'local-cli' }
    }
  )
  expect(agentResp.ok).toBe(false)
  if (!agentResp.ok) {
    expect(agentResp.error.message).toMatch(/Only the owner/)
  }

  // Owner concurrent atomic edits to two distinct groups keep both rules, and unsafe/unlinked edits fail.
  let savedBot = withLark
  vi.spyOn(runtime.bots, 'update').mockImplementation(async (_id, edit) => {
    const patch = typeof edit === 'function' ? edit(savedBot) : edit
    if (patch) {
      const { applyBotUpdates } = await import('#shared/rpc-contract/bots-params')
      savedBot = applyBotUpdates(savedBot, patch)
    }
    return savedBot
  })
  const ownerCtx = { caller: { kind: 'desktop' as const } }
  const [res1, res2, badUnsafe, badApp] = await Promise.all([
    dispatcher.dispatch(
      {
        id: 'o1',
        authToken: '',
        method: 'bots.update',
        params: {
          botId: withLark.id,
          updates: {
            setLarkGroupRegexTrigger: {
              appId: 'cli_a1b2c3d4e5f60001',
              chatId: 'oc_grp_a',
              chatName: 'Group A',
              rule: { enabled: true, pattern: '^告警' }
            }
          }
        }
      },
      ownerCtx
    ),
    dispatcher.dispatch(
      {
        id: 'o2',
        authToken: '',
        method: 'bots.update',
        params: {
          botId: withLark.id,
          updates: {
            setLarkGroupRegexTrigger: {
              appId: 'cli_a1b2c3d4e5f60001',
              chatId: 'oc_grp_b',
              chatName: 'Group B',
              rule: { enabled: true, pattern: 'oncall|故障' }
            }
          }
        }
      },
      ownerCtx
    ),
    dispatcher.dispatch(
      {
        id: 'o3',
        authToken: '',
        method: 'bots.update',
        params: {
          botId: withLark.id,
          updates: {
            setLarkGroupRegexTrigger: {
              appId: 'cli_a1b2c3d4e5f60001',
              chatId: 'oc_grp_c',
              rule: { enabled: true, pattern: '(a+)+$' }
            }
          }
        }
      },
      ownerCtx
    ),
    dispatcher.dispatch(
      {
        id: 'o4',
        authToken: '',
        method: 'bots.update',
        params: {
          botId: withLark.id,
          updates: {
            setLarkGroupRegexTrigger: {
              appId: 'cli_unlinked_000001',
              chatId: 'oc_grp_c',
              rule: { enabled: true, pattern: '^告警' }
            }
          }
        }
      },
      ownerCtx
    )
  ])
  expect(res1.ok).toBe(true)
  expect(res2.ok).toBe(true)
  expect(badUnsafe.ok).toBe(false)
  if (!badUnsafe.ok) {
    expect(badUnsafe.error.message).toContain('lark_group_regex_unsafe_pattern')
  }
  expect(badApp.ok).toBe(false)
  if (!badApp.ok) {
    expect(badApp.error.message).toContain('lark_group_regex_app_not_linked')
  }
  expect(savedBot.larkGroupRegexTriggers?.map((r) => r.chatId)).toEqual([
    'oc_grp_secret',
    'oc_grp_a',
    'oc_grp_b'
  ])

  // Replacing an app at the 100-rule limit with a new app + its first rule validates against post-prune rules.
  savedBot = {
    ...withLark,
    larkApps: [{ appId: 'cli_a1b2c3d4e5f60001', region: 'feishu' }],
    larkGroupRegexTriggers: Array.from({ length: 100 }, (_, i) => ({
      appId: 'cli_a1b2c3d4e5f60001',
      chatId: `oc_full_${i}`,
      enabled: true,
      pattern: '^告警'
    }))
  }
  const replaceAtCap = await dispatcher.dispatch(
    {
      id: 'o5',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          larkApps: [{ appId: 'cli_a1b2c3d4e5f60002', region: 'lark' }],
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: { enabled: true, pattern: '^alert' }
          }
        }
      }
    },
    ownerCtx
  )
  expect(replaceAtCap.ok).toBe(true)
  expect(savedBot.larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: true,
      pattern: '^alert'
    })
  ])

  // Interleaved two-owner-session edits:
  // Session 2 disables or deletes a rule while Session 1 still holds an open editor / stale toggle.
  // Session 1's partial pattern save must preserve enabled=false and must not recreate a deleted rule.
  const disableRule = await dispatcher.dispatch(
    {
      id: 'o6',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: { enabled: false, requireExisting: true }
          }
        }
      }
    },
    ownerCtx
  )
  expect(disableRule.ok).toBe(true)
  expect(savedBot.larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: false,
      pattern: '^alert'
    })
  ])

  const stalePatternSave = await dispatcher.dispatch(
    {
      id: 'o7',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: { pattern: '^critical', requireExisting: true }
          }
        }
      }
    },
    ownerCtx
  )
  expect(stalePatternSave.ok).toBe(true)
  expect(savedBot.larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: false,
      pattern: '^critical'
    })
  ])

  // Session 2 deletes the rule; Session 1's stale pattern save and stale toggle must both be rejected.
  const clearRule = await dispatcher.dispatch(
    {
      id: 'o8',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: null
          }
        }
      }
    },
    ownerCtx
  )
  expect(clearRule.ok).toBe(true)
  expect(savedBot.larkGroupRegexTriggers).toBeUndefined()

  const resurrectByPattern = await dispatcher.dispatch(
    {
      id: 'o9',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: { pattern: '^should-not-recreate', requireExisting: true }
          }
        }
      }
    },
    ownerCtx
  )
  expect(resurrectByPattern.ok).toBe(false)
  if (!resurrectByPattern.ok) {
    expect(resurrectByPattern.error.message).toContain('lark_group_regex_rule_not_found')
  }
  const resurrectByToggle = await dispatcher.dispatch(
    {
      id: 'o10',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_new_1',
            rule: { enabled: true, requireExisting: true }
          }
        }
      }
    },
    ownerCtx
  )
  expect(resurrectByToggle.ok).toBe(false)
  if (!resurrectByToggle.ok) {
    expect(resurrectByToggle.error.message).toContain('lark_group_regex_rule_not_found')
  }
  expect(savedBot.larkGroupRegexTriggers).toBeUndefined()

  // Delete-then-recreate same-group rule: stale editor/toggle referencing the original ruleId
  // must NOT overwrite or toggle the newly created replacement rule (even if pattern matches).
  const createOriginal = await dispatcher.dispatch(
    {
      id: 'o11',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: { enabled: true, pattern: '^old' }
          }
        }
      }
    },
    ownerCtx
  )
  expect(createOriginal.ok).toBe(true)
  const originalRuleId = savedBot.larkGroupRegexTriggers?.[0]?.ruleId
  expect(typeof originalRuleId).toBe('string')

  // Session 2 deletes the original rule and creates a fresh rule for the exact same (appId, chatId).
  await dispatcher.dispatch(
    {
      id: 'o12',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: null
          }
        }
      }
    },
    ownerCtx
  )
  const createReplacement = await dispatcher.dispatch(
    {
      id: 'o13',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: { enabled: true, pattern: '^old' }
          }
        }
      }
    },
    ownerCtx
  )
  expect(createReplacement.ok).toBe(true)
  const replacementRuleId = savedBot.larkGroupRegexTriggers?.[0]?.ruleId
  expect(typeof replacementRuleId).toBe('string')
  expect(replacementRuleId).not.toBe(originalRuleId)

  // Session 1's stale pattern save & stale toggle for originalRuleId must be rejected.
  const staleOverwriteReplacement = await dispatcher.dispatch(
    {
      id: 'o14',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: {
              pattern: '^hijacked',
              requireExisting: true,
              expectedRuleId: originalRuleId,
              expectedPattern: '^old'
            }
          }
        }
      }
    },
    ownerCtx
  )
  expect(staleOverwriteReplacement.ok).toBe(false)
  if (!staleOverwriteReplacement.ok) {
    expect(staleOverwriteReplacement.error.message).toContain('lark_group_regex_rule_not_found')
  }
  const staleToggleReplacement = await dispatcher.dispatch(
    {
      id: 'o15',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: {
              enabled: false,
              requireExisting: true,
              expectedRuleId: originalRuleId
            }
          }
        }
      }
    },
    ownerCtx
  )
  expect(staleToggleReplacement.ok).toBe(false)
  if (!staleToggleReplacement.ok) {
    expect(staleToggleReplacement.error.message).toContain('lark_group_regex_rule_not_found')
  }

  // Concurrent pattern edit on the SAME ruleId: stale editor opened on '^old' must not clobber '^v2'.
  const editToV2 = await dispatcher.dispatch(
    {
      id: 'o16',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: {
              pattern: '^v2',
              requireExisting: true,
              expectedRuleId: replacementRuleId,
              expectedPattern: '^old'
            }
          }
        }
      }
    },
    ownerCtx
  )
  expect(editToV2.ok).toBe(true)
  const staleClobberV2 = await dispatcher.dispatch(
    {
      id: 'o17',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: withLark.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60002',
            chatId: 'oc_recreate',
            rule: {
              pattern: '^stale-clobber',
              requireExisting: true,
              expectedRuleId: replacementRuleId,
              expectedPattern: '^old'
            }
          }
        }
      }
    },
    ownerCtx
  )
  expect(staleClobberV2.ok).toBe(false)
  if (!staleClobberV2.ok) {
    expect(staleClobberV2.error.message).toContain('lark_group_regex_rule_changed')
  }
  expect(savedBot.larkGroupRegexTriggers).toEqual([
    {
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_recreate',
      ruleId: replacementRuleId,
      enabled: true,
      pattern: '^v2'
    }
  ])
})
