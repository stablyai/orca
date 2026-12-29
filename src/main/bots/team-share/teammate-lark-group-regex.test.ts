// Owner-only authorization, teammate redaction, and atomic concurrency for Feishu/Lark group regex triggers via RPC.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import type { BotShareDevice } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'
import { makeTestBot } from '../core/bot.test-fixture'

const ALL_RPC_METHODS = await loadAllRpcMethods()

const AGENT: Bot = makeTestBot({
  id: 'bot-shared',
  agent: 'claude',
  folderWorkspaceId: 'home-shared',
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
})

const device: BotShareDevice = {
  deviceId: 'share-device',
  scope: 'runtime',
  devicePublicKeyB64: '',
  pairedAt: 1,
  botId: AGENT.id,
  accountId: 'acct-mate'
}
const TEAMMATE = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY])
const OWNER_CTX = { caller: { kind: 'desktop' as const } }

let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

type BotRecordsApi = {
  list: () => Bot[]
  update: (
    id: string,
    edit: BotHostUpdates | ((current: Bot) => BotHostUpdates | null)
  ) => Promise<Bot>
}

function botRecordsOf(service: OrcaRuntimeService): BotRecordsApi {
  const botsPart: unknown = service.parts.bots
  const records =
    typeof botsPart === 'object' && botsPart !== null
      ? (Reflect.get(botsPart, 'records') ?? Reflect.get(botsPart, 'bots'))
      : undefined
  return fake<BotRecordsApi>(records)
}

beforeEach(() => {
  runtime = new OrcaRuntimeService(
    fake(withInMemorySessions({ getBots: () => [AGENT], getSettings: () => ({}) }))
  )
  vi.spyOn(botRecordsOf(runtime), 'list').mockReturnValue([AGENT])
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function callAsTeammate(
  scope: RpcCallerScope,
  method: string,
  params: unknown
): Promise<unknown> {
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

function attachInMemoryBotStore(initial: Bot): {
  read: () => Bot
  reset: (next: Bot) => void
  sendRegex: (
    id: string,
    setLarkGroupRegexTrigger: Record<string, unknown>
  ) => ReturnType<RpcDispatcher['dispatch']>
} {
  let savedBot = initial
  vi.spyOn(botRecordsOf(runtime), 'update').mockImplementation(async (_id, edit) => {
    const patch = typeof edit === 'function' ? edit(savedBot) : edit
    if (patch) {
      savedBot = applyBotUpdates(savedBot, patch)
    }
    return savedBot
  })
  return {
    read: () => savedBot,
    reset: (next) => {
      savedBot = next
    },
    sendRegex: (id, setLarkGroupRegexTrigger) =>
      dispatcher.dispatch(
        {
          id,
          authToken: '',
          method: 'bots.update',
          params: { botId: AGENT.id, updates: { setLarkGroupRegexTrigger } }
        },
        OWNER_CTX
      )
  }
}

it('refuses teammates and agent CLI callers from mutating group regex triggers and hides rules from teammates', async () => {
  const updateSpy = vi.spyOn(botRecordsOf(runtime), 'update')
  await expect(
    callAsTeammate(TEAMMATE, 'bots.update', {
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

  const listed = JSON.stringify(await callAsTeammate(TEAMMATE, 'bots.list', {}))
  expect(listed).not.toContain('oc_grp_secret')
  expect(listed).not.toContain('larkGroupRegexTriggers')

  const agentResp = await dispatcher.dispatch(
    {
      id: 'r-agent',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: AGENT.id,
        updates: {
          setLarkGroupRegexTrigger: {
            appId: 'cli_a1b2c3d4e5f60001',
            chatId: 'oc_grp_secret',
            rule: null
          }
        }
      }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(agentResp.ok).toBe(false)
  if (!agentResp.ok) {
    expect(agentResp.error.message).toMatch(/Only the owner/)
  }
  expect(updateSpy).not.toHaveBeenCalled()
})

it('applies concurrent owner regex edits atomically, rejects unsafe or unlinked rules, and prunes before cap checks on app replace', async () => {
  const store = attachInMemoryBotStore(AGENT)
  const [res1, res2, badUnsafe, badApp] = await Promise.all([
    store.sendRegex('o1', {
      appId: 'cli_a1b2c3d4e5f60001',
      chatId: 'oc_grp_a',
      chatName: 'Group A',
      rule: { enabled: true, pattern: '^告警' }
    }),
    store.sendRegex('o2', {
      appId: 'cli_a1b2c3d4e5f60001',
      chatId: 'oc_grp_b',
      chatName: 'Group B',
      rule: { enabled: true, pattern: 'oncall|故障' }
    }),
    store.sendRegex('o3', {
      appId: 'cli_a1b2c3d4e5f60001',
      chatId: 'oc_grp_c',
      rule: { enabled: true, pattern: '(a+)+$' }
    }),
    store.sendRegex('o4', {
      appId: 'cli_unlinked_000001',
      chatId: 'oc_grp_c',
      rule: { enabled: true, pattern: '^告警' }
    })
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
  expect(store.read().larkGroupRegexTriggers?.map((r) => r.chatId)).toEqual([
    'oc_grp_secret',
    'oc_grp_a',
    'oc_grp_b'
  ])

  // Replacing an app at the 100-rule limit with a new app + its first rule validates against post-prune rules.
  store.reset({
    ...AGENT,
    larkApps: [{ appId: 'cli_a1b2c3d4e5f60001', region: 'feishu' }],
    larkGroupRegexTriggers: Array.from({ length: 100 }, (_, i) => ({
      appId: 'cli_a1b2c3d4e5f60001',
      chatId: `oc_full_${i}`,
      enabled: true,
      pattern: '^告警'
    }))
  })
  const replaceAtCap = await dispatcher.dispatch(
    {
      id: 'o5',
      authToken: '',
      method: 'bots.update',
      params: {
        botId: AGENT.id,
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
    OWNER_CTX
  )
  expect(replaceAtCap.ok).toBe(true)
  expect(store.read().larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: true,
      pattern: '^alert'
    })
  ])
})

it('rejects stale edits and toggles after another owner session clears a rule', async () => {
  const store = attachInMemoryBotStore({
    ...AGENT,
    larkApps: [{ appId: 'cli_a1b2c3d4e5f60002', region: 'lark' }],
    larkGroupRegexTriggers: [
      {
        appId: 'cli_a1b2c3d4e5f60002',
        chatId: 'oc_new_1',
        enabled: true,
        pattern: '^alert'
      }
    ]
  })

  const disableRule = await store.sendRegex('o6', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_new_1',
    rule: { enabled: false, requireExisting: true }
  })
  expect(disableRule.ok).toBe(true)
  expect(store.read().larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: false,
      pattern: '^alert'
    })
  ])

  const stalePatternSave = await store.sendRegex('o7', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_new_1',
    rule: { pattern: '^critical', requireExisting: true }
  })
  expect(stalePatternSave.ok).toBe(true)
  expect(store.read().larkGroupRegexTriggers).toEqual([
    expect.objectContaining({
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_new_1',
      enabled: false,
      pattern: '^critical'
    })
  ])

  const clearRule = await store.sendRegex('o8', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_new_1',
    rule: null
  })
  expect(clearRule.ok).toBe(true)
  expect(store.read().larkGroupRegexTriggers).toBeUndefined()

  const resurrectByPattern = await store.sendRegex('o9', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_new_1',
    rule: { pattern: '^should-not-recreate', requireExisting: true }
  })
  expect(resurrectByPattern.ok).toBe(false)
  if (!resurrectByPattern.ok) {
    expect(resurrectByPattern.error.message).toContain('lark_group_regex_rule_not_found')
  }
  const resurrectByToggle = await store.sendRegex('o10', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_new_1',
    rule: { enabled: true, requireExisting: true }
  })
  expect(resurrectByToggle.ok).toBe(false)
  if (!resurrectByToggle.ok) {
    expect(resurrectByToggle.error.message).toContain('lark_group_regex_rule_not_found')
  }
  expect(store.read().larkGroupRegexTriggers).toBeUndefined()
})

it('rejects stale adds, edits, toggles, and clears across rule deletion, recreation, and concurrent updates', async () => {
  const store = attachInMemoryBotStore({
    ...AGENT,
    larkApps: [{ appId: 'cli_a1b2c3d4e5f60002', region: 'lark' }],
    larkGroupRegexTriggers: undefined
  })

  const createOriginal = await store.sendRegex('o11', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: { enabled: true, pattern: '^old', requireAbsent: true }
  })
  expect(createOriginal.ok).toBe(true)
  const originalRuleId = store.read().larkGroupRegexTriggers?.[0]?.ruleId
  expect(typeof originalRuleId).toBe('string')

  // Stale window Add (requireAbsent) fails for both different and identical patterns.
  for (const [id, pattern] of [
    ['o11a', '^other'],
    ['o11b', '^old']
  ] as const) {
    const staleAdd = await store.sendRegex(id, {
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_recreate',
      rule: { enabled: true, pattern, requireAbsent: true }
    })
    expect(staleAdd.ok).toBe(false)
    if (!staleAdd.ok) {
      expect(staleAdd.error.message).toContain('lark_group_regex_rule_exists')
    }
  }
  expect(store.read().larkGroupRegexTriggers).toEqual([
    {
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_recreate',
      ruleId: originalRuleId,
      enabled: true,
      pattern: '^old'
    }
  ])

  // Session 2 deletes the original rule and creates a fresh rule with the exact same pattern.
  await store.sendRegex('o12', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    expectedRuleId: originalRuleId,
    expectedPattern: '^old',
    rule: null
  })
  const createReplacement = await store.sendRegex('o13', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: { enabled: true, pattern: '^old', requireAbsent: true }
  })
  expect(createReplacement.ok).toBe(true)
  const replacementRuleId = store.read().larkGroupRegexTriggers?.[0]?.ruleId
  expect(typeof replacementRuleId).toBe('string')
  expect(replacementRuleId).not.toBe(originalRuleId)

  // Session 1's stale edit, toggle, clear, and legacy unversioned clear must not touch the replacement.
  const staleOverwriteReplacement = await store.sendRegex('o14', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: {
      pattern: '^hijacked',
      requireExisting: true,
      expectedRuleId: originalRuleId,
      expectedPattern: '^old'
    }
  })
  expect(staleOverwriteReplacement.ok).toBe(false)
  if (!staleOverwriteReplacement.ok) {
    expect(staleOverwriteReplacement.error.message).toContain('lark_group_regex_rule_not_found')
  }
  const staleToggleReplacement = await store.sendRegex('o15', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: { enabled: false, requireExisting: true, expectedRuleId: originalRuleId }
  })
  expect(staleToggleReplacement.ok).toBe(false)
  if (!staleToggleReplacement.ok) {
    expect(staleToggleReplacement.error.message).toContain('lark_group_regex_rule_not_found')
  }
  const staleClearReplacement = await store.sendRegex('o15b', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    expectedRuleId: originalRuleId,
    expectedPattern: '^old',
    rule: null
  })
  expect(staleClearReplacement.ok).toBe(false)
  if (!staleClearReplacement.ok) {
    expect(staleClearReplacement.error.message).toContain('lark_group_regex_rule_changed')
  }
  const staleLegacyClear = await store.sendRegex('o15c', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    expectUnversionedRule: true,
    expectedPattern: '^old',
    rule: null
  })
  expect(staleLegacyClear.ok).toBe(false)
  if (!staleLegacyClear.ok) {
    expect(staleLegacyClear.error.message).toContain('lark_group_regex_rule_changed')
  }

  // Concurrent pattern edit on the same ruleId: stale editor and stale clear opened on '^old' must not touch '^v2'.
  const editToV2 = await store.sendRegex('o16', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: {
      pattern: '^v2',
      requireExisting: true,
      expectedRuleId: replacementRuleId,
      expectedPattern: '^old'
    }
  })
  expect(editToV2.ok).toBe(true)
  const staleClobberV2 = await store.sendRegex('o17', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    rule: {
      pattern: '^stale-clobber',
      requireExisting: true,
      expectedRuleId: replacementRuleId,
      expectedPattern: '^old'
    }
  })
  expect(staleClobberV2.ok).toBe(false)
  if (!staleClobberV2.ok) {
    expect(staleClobberV2.error.message).toContain('lark_group_regex_rule_changed')
  }
  const staleClearV2 = await store.sendRegex('o18', {
    appId: 'cli_a1b2c3d4e5f60002',
    chatId: 'oc_recreate',
    expectedRuleId: replacementRuleId,
    expectedPattern: '^old',
    rule: null
  })
  expect(staleClearV2.ok).toBe(false)
  if (!staleClearV2.ok) {
    expect(staleClearV2.error.message).toContain('lark_group_regex_rule_changed')
  }
  expect(store.read().larkGroupRegexTriggers).toEqual([
    {
      appId: 'cli_a1b2c3d4e5f60002',
      chatId: 'oc_recreate',
      ruleId: replacementRuleId,
      enabled: true,
      pattern: '^v2'
    }
  ])
})
