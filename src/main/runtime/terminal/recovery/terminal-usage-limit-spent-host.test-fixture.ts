import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { effectiveProviderCooldowns } from '#shared/settings/account-fallback-cooldowns'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { limitProjector } from './terminal-limit-eligibility'
import { onwardAdapterMethods } from '../../../providers/accounts/automatic-switch-onward'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import { vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { agyCooldownKey } from '../../../antigravity/accounts/agy-quota-group'
import { antigravityHostAccountHome } from '../../../antigravity/acp/antigravity-host-acp'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import * as codexHarness from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { makeReading } from '../../../providers/accounts/automatic-switch.test-fixture'
import * as managedSwitch from '../../../providers/accounts/automatic-account-switch'
import { switchAntigravityAfterLimit } from '../../../providers/accounts/automatic-antigravity-account-switch'
import * as agyFixture from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  hostSelectionId,
  markManagedAccountSignedOut
} from '../../../providers/accounts/host-account-mutation-queue'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { offHostLimitRecorder } from './terminal-usage-limit-cooldown'
import * as detect from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, PANE_KEY } from './terminal-usage-limit.test-fixture'
import {
  activePatch,
  paneRestartMover,
  type PaneRestartOptions
} from './terminal-usage-limit-restart-cases.test-fixture'

const LIMIT_FN = {
  claude: detect.detectClaudeTerminalUsageLimit,
  codex: detect.detectCodexTerminalUsageLimit,
  antigravity: detect.detectAntigravityTerminalUsageLimit
} as const

export function spentHostTerminal(input: {
  o: PaneRestartOptions
  now: () => number
  root: string
  order: readonly string[]
  homes: Map<string, string>
  panes: AutomaticSwitchTerminalPane[]
  paneAccts: Map<string, string | null | undefined>
  rows: Map<string, ReturnType<typeof makeRow>>
  store: {
    getSettings: () => GlobalSettings
    updateSettings: (patch: Partial<GlobalSettings>) => void
    flushPendingOrThrowAsync: () => Promise<void>
  }
  agy: Awaited<ReturnType<typeof agyFixture.createAgyHarness>> | undefined
  agyReadings: Record<string, Parameters<typeof agyFixture.storedAccount>[2]> | undefined
  usageRevision: () => number
  isEnabled: () => boolean
}) {
  const { o, root, order, homes, panes, paneAccts, rows, store, agy, agyReadings, isEnabled, now } =
    input
  const [NOW, B_CD, { provider }] = [SPENT_HOST_NOW, SPENT_HOST_B_CD, o]
  const isAgy = provider === 'antigravity'
  const { getSettings, updateSettings } = store
  const hostAccount = () =>
    isAgy ? AGY_HOST_SELECTION.current() : hostSelectionId(provider, getSettings())
  const hostHome = async () => {
    if (isAgy) {
      return antigravityHostAccountHome(root)
    }
    const path = homes.get(hostAccount() ?? '')
    const variable =
      provider === 'claude' ? ('CLAUDE_CONFIG_DIR' as const) : ('CODEX_HOME' as const)
    return path ? { variable, path } : null
  }
  const noteOffHostLimit = vi.fn(offHostLimitRecorder(() => store, provider))
  const runFacts = new TerminalRunFactsRegister()
  const mover = paneRestartMover(isEnabled, panes, rows, o.delivery)
  const usageListeners = { onStateChange: () => () => {}, onUsageChange: () => () => {} }
  const usage =
    o.room && !isAgy
      ? {
          cachedAccountUsage: () =>
            indexAccountUsageObservations(
              null,
              order.map((accountId) => ({
                accountId,
                rateLimits: makeReading(provider, accountId, {
                  weekly: [accountId === 'c' ? 100 : 99, B_CD],
                  updatedAt: NOW
                })
              }))
            ),
          cachedUsageRevision: () => 1,
          cachedAntigravityAccounts: () => [],
          ...usageListeners
        }
      : agyReadings && isAgy
        ? {
            cachedAccountUsage: () => new Map(),
            cachedUsageRevision: input.usageRevision,
            ...usageListeners,
            cachedAntigravityAccounts: () =>
              order.map((accountId) => ({
                accountId,
                email: `${accountId}@example.invalid`,
                active: hostAccount() === accountId,
                rateLimits: agyReadings[accountId] ?? null
              }))
          }
        : null
  const baseDeps = { settings: getSettings, saveState: updateSettings, now }
  const switchSpy = vi.fn<AutomaticSwitchAdapter['switch']>(async (input) => {
    await o.onSwitchStart?.()
    if (isAgy) {
      return switchAntigravityAfterLimit(input, {
        ...baseDeps,
        runtime: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
          requireStore: () => ({ getSettings }) as never,
          getUsageRateLimits: () => null,
          onAntigravityAccountSwitched: async () => {
            AGY_HOST_SELECTION.note(agy!.vault())
            return {}
          }
        },
        flushState: async () => {},
        launchEnvironment: async () => ({ HOME: root }),
        service: agy!.service
      })
    }
    return managedSwitch.switchAccountAfterLimit(
      { ...input, provider },
      {
        ...baseDeps,
        lane: managedSwitch.MANAGED_ACCOUNT_LANES[provider],
        rateLimits: usage,
        launchEnv: () => o.launchEnv ?? {},
        launchHome: hostHome,
        hostLaunchHome: hostHome,
        markSignedOut: (id, at) => {
          const s = getSettings()
          const c = provider === 'claude' && s.claudeManagedAccounts
          const x = provider === 'codex' && s.codexManagedAccounts
          const nextC = c ? markManagedAccountSignedOut(c, id, at) : null
          const nextX = x ? markManagedAccountSignedOut(x, id, at) : null
          if (nextC) {
            updateSettings({ claudeManagedAccounts: nextC })
          } else if (nextX) {
            updateSettings({ codexManagedAccounts: nextX })
          }
        },
        transcript: async () => undefined,
        canPrepare: () => true,
        select: async (nextId, beforeCommit) => {
          await o.onSelect?.()
          beforeCommit(() => true)
          updateSettings(activePatch(provider, nextId))
          return { activeAccountId: nextId }
        }
      }
    )
  })
  const followHostMove = isAgy
    ? followAgyHostMove(
        { settings: getSettings, isAgyHost: () => true, requireStore: () => store },
        AGY_HOST_SELECTION.target
      )
    : undefined
  const restarts: { paneKey: string; sessionId?: string; account: string | null | undefined }[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: isAgy ? 'Antigravity' : provider === 'claude' ? 'Claude' : 'Codex',
    ...(isAgy
      ? { after: () => automaticAccountSwitchAfter(getSettings(), provider) }
      : managedSwitchHistory(provider, getSettings, () => usage)),
    idle: () => true,
    stateKey: () => 'k',
    targetHold: switchTargetHold(
      provider,
      getSettings,
      () => usage,
      isAgy ? undefined : hostAccount
    ),
    ...onwardAdapterMethods(provider, getSettings),
    followHostMove,
    switch: switchSpy,
    terminal: {
      agents: [provider],
      resumes: o.resumes ?? true,
      limit: LIMIT_FN[provider],
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: (p) => paneAccts.get(p.pty.ptyId),
      hostAccount,
      noteOffHostLimit,
      paneStillMoves: async () => {
        await o.onMoveCheck?.()
        return true
      },
      noteRestarted: (ptyId, acct, ctx) => {
        paneAccts.set(ptyId, acct)
        const pane = panes.find((p) => p.pty.ptyId === ptyId)
        restarts.push({
          paneKey: pane?.paneKey ?? ptyId,
          sessionId: ctx?.session?.id ?? pane?.session?.id,
          account: acct
        })
      }
    }
  }
  const trigger = new TerminalUsageLimit({
    runFacts,
    isSwitchingEnabled: isEnabled,
    adapters: () => new Map([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: hostHome,
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => effectiveProviderCooldowns(getSettings(), provider, usage, now()),
    availability: (scope, a, at) => limitProjector(getSettings(), usage, at)(scope, a).tuple,
    now
  })
  return { trigger, hostAccount, noteOffHostLimit, runFacts, switchSpy, restarts }
}

export const SPENT_HOST_NOW = Date.UTC(2026, 11, 24, 18, 0, 0)
export const SPENT_HOST_HOUR = 60 * 60_000
export const SPENT_HOST_B_CD = SPENT_HOST_NOW + 3 * SPENT_HOST_HOUR
const A_RESET = SPENT_HOST_NOW + 2 * SPENT_HOST_HOUR
const AGY_CREDS = [agyFixture.SOURCE, agyFixture.DESTINATION, agyFixture.THIRD, agyFixture.FOURTH]
const CLAUDE_TOK = JSON.stringify({
  claudeAiOauth: {
    accessToken: 't',
    refreshToken: 'r',
    expiresAt: SPENT_HOST_NOW + SPENT_HOST_HOUR,
    refreshTokenExpiresAt: SPENT_HOST_NOW + 24 * SPENT_HOST_HOUR
  }
})

export async function setupSpentHost(
  tempDirs: string[],
  o: PaneRestartOptions & {
    agyReadings?: Record<string, Parameters<typeof agyFixture.storedAccount>[2]>
    extraFb?: Record<string, number>
    startedAt?: readonly number[]
    now?: () => number
  }
) {
  const [NOW, HOUR, B_CD] = [SPENT_HOST_NOW, SPENT_HOST_HOUR, SPENT_HOST_B_CD]
  const { provider } = o
  const isAgy = provider === 'antigravity'
  const [host, order] = [o.host === undefined ? 'b' : o.host, o.order ?? ['a', 'b', 'c']]
  const root = mkdtempSync(join(tmpdir(), `orca-spent-${provider}-`))
  tempDirs.push(root)
  const homes = new Map<string, string>()
  const spent = o.spent ?? (host ? [host] : [])
  let settings: GlobalSettings = { ...getDefaultSettings(root), automaticAccountSwitching: true }
  let agy: Awaited<ReturnType<typeof agyFixture.createAgyHarness>> | undefined
  let [rev, cooldownSaves] = [1, 0]
  const agyReadings = o.agyReadings ? { ...o.agyReadings } : undefined

  const getSettings = () => settings
  const updateSettings = (p: Partial<GlobalSettings>) => {
    if ('accountCooldowns' in p || 'accountFallbackCooldowns' in p) {
      cooldownSaves += 1
    }
    settings = { ...settings, ...p }
  }
  const store = { getSettings, updateSettings, flushPendingOrThrowAsync: async () => {} }
  const now = o.now ?? (() => NOW)
  const isEnabled = () => settings.automaticAccountSwitching === true
  const cd = Object.fromEntries(
    spent.map((id) => [isAgy ? agyCooldownKey(id, 'gemini') : `v1:m:${id}:all`, B_CD])
  )
  if (isAgy) {
    agy = await agyFixture.createAgyHarness(root, {
      selectedAccountId: host ?? undefined,
      accounts: order.map((id, i) =>
        agyFixture.storedAccount(id, AGY_CREDS[i]!, o.agyReadings?.[id])
      ),
      onVaultRead: o.onSelect,
      now
    })
    AGY_HOST_SELECTION.note(host === null ? { selectedAccountId: null, accounts: [] } : agy.vault())
    settings = { ...agy.settings(), automaticAccountSwitching: true }
  } else {
    installFakeAppEnvironment({ getPath: () => root })
    Object.assign(settings, activePatch(provider, host!), {
      providerAccountOrder: { [provider]: [...order] }
    })
    if (provider === 'claude') {
      const router = new ClaudeProfileRouter({
        getSettings,
        dataRoot: root,
        userHome: root,
        env: {}
      })
      settings.claudeManagedAccounts = order.map((id) => {
        const home = router.accountHome(id)
        homes.set(id, home)
        mkdirSync(home, { recursive: true })
        const oauthAccount = { emailAddress: `${id}@x.invalid`, organizationUuid: `o-${id}` }
        writeFileSync(claudeStateFile(home, root), JSON.stringify({ oauthAccount }))
        writeFileSync(join(home, '.credentials.json'), CLAUDE_TOK)
        return {
          id,
          email: oauthAccount.emailAddress,
          organizationUuid: oauthAccount.organizationUuid,
          authMethod: 'subscription-oauth' as const,
          managedAuthPath: home,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      })
      installClaudeProfileRouter(router)
    } else {
      settings.codexShareHistoryAcrossAccounts = o.resumes ?? true
      settings.codexManagedAccounts = order.map((id) => {
        const auth = codexHarness.createCodexAuthJson(`${id}@x.invalid`, `p-${id}`, 'r')
        const home = codexHarness.createManagedAuth(root, id, auth)
        homes.set(id, home)
        return codexHarness.createCodexAccountRecord(id, `${id}@x.invalid`, `p-${id}`, home)
      })
    }
  }
  settings.accountCooldowns = { [provider]: { ...cd, ...o.extraCd } }
  if (o.extraFb) {
    settings.accountFallbackCooldowns = { [provider]: { ...o.extraFb } }
  }

  const at = (i: number) => o.startedAt?.[i] ?? NOW - 1000 + i * 5
  const n = o.paneCount ?? 1
  const paneAccts = new Map<string, string | null | undefined>()
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const failure = {
    claude: {
      error: 'rate_limit',
      message: o.noReset ? "You've hit your limit" : "You've hit your limit · resets 8pm (UTC)"
    },
    codex: {
      error: 'usage_limit_exceeded',
      message: "You've hit your usage limit.",
      ...(o.noReset ? {} : { resetsAt: A_RESET })
    },
    antigravity: { error: 'error', message: 'Individual quota reached. Resets in 2h0m0s.' }
  }[provider]
  const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: n }, (_, i) => {
    const acct = o.accounts?.[i] ?? order[0] ?? 'a'
    const paneKey = n === 1 ? PANE_KEY : `tab-1:leaf-${i + 1}`
    const pty = { ...makePty(`pty-${i}`), launchToken: `launch-${i}` }
    const session = isAgy
      ? { key: 'conversation_id' as const, id: `conv-${i}` }
      : {
          key: 'session_id' as const,
          id: `sess-${i}`,
          transcriptPath: join(homes.get(acct)!, 'projects', `sess-${i}.jsonl`)
        }
    paneAccts.set(pty.ptyId, acct)
    const model = isAgy ? 'gemini-4-neon-high' : o.models?.[i]
    const paneFailure =
      o.resets?.[i] !== undefined
        ? isAgy
          ? {
              ...failure,
              message: `Individual quota reached. Resets in ${Math.round((o.resets[i]! - at(i)) / HOUR)}h0m0s.`
            }
          : { ...failure, resetsAt: o.resets[i] }
        : failure
    rows.set(
      paneKey,
      makeRow({
        agentType: provider,
        paneKey,
        ...(model ? { model } : {}),
        ...(isAgy ? { providerSession: session } : {}),
        stateStartedAt: at(i),
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: at(i),
          failure: paneFailure
        }
      })
    )
    return {
      agent: provider,
      pty,
      paneKey,
      session,
      ...(o.cannotFollow ? { cannotFollow: true } : {})
    }
  })
  const { trigger, hostAccount, noteOffHostLimit, runFacts, switchSpy, restarts } =
    spentHostTerminal({
      o,
      root,
      order,
      homes,
      store,
      agy,
      agyReadings,
      isEnabled,
      now,
      panes,
      paneAccts,
      rows,
      usageRevision: () => rev
    })
  return {
    send: (kind: 'driving' | 'orchestration') =>
      runFacts.recordInput(panes[0]!.pty.ptyId, kind, kind === 'driving' ? '\x1b[A' : 'New mail'),
    switchSpy,
    restarts,
    noteOffHostLimit,
    hostAccount,
    settings: getSettings,
    setSettings: updateSettings,
    saves: () => cooldownSaves,
    setAgyReading: async (id: string, reading: Parameters<typeof agyFixture.storedAccount>[2]) => {
      if (agyReadings) {
        agyReadings[id] = reading
      }
      rev += 1
      await agy?.service.runPromptFreeUsageOp(async ({ store: vaultStore }) => {
        const vault = await vaultStore.read()
        const acc = vault.accounts.find((a) => a.id === id)
        if (acc) {
          acc.usage = reading
            ? [
                {
                  target: { runtime: 'host', wslDistro: null },
                  rateLimits: reading,
                  source: 'active'
                }
              ]
            : []
          await vaultStore.write(vault)
        }
      })
    },
    paneAccount: (i = 0) => paneAccts.get(panes[i]!.pty.ptyId),
    stop: (
      i = 0,
      turn = 0,
      signedOut: boolean | 'noSubscription' = false,
      failureMessage?: string
    ) => {
      const pane = panes[i]!
      const row = rows.get(pane.paneKey)!
      if (signedOut && provider === 'claude') {
        const turnStartedAt = at(i) + turn - 1
        row.providerSession = pane.session!
        row.launchToken = pane.pty.launchToken ?? undefined
        row.turnStartedAt = turnStartedAt
        row.prompt = CONTINUE_PROMPT
        row.observation = {
          origin: 'hook',
          authorityId: 'test',
          incarnation: 1,
          revision: 1,
          observedAt: NOW
        }
        rows.set(pane.paneKey, {
          ...row,
          mainAgent: { state: 'working', stateStartedAt: turnStartedAt }
        })
        trigger.observe(movedToDone({ paneKey: pane.paneKey, from: 'done', to: 'working' }))
        rows.set(pane.paneKey, row)
      }
      if (signedOut === 'noSubscription') {
        row.mainAgent!.failure = {
          error: 'oauth_org_not_allowed',
          message: "Claude Code can't use your Claude subscription"
        }
      } else if (signedOut) {
        row.mainAgent!.failure = {
          error: provider === 'claude' ? 'authentication_failed' : 'unauthorized',
          message: 'Login expired · Please run /login'
        }
      } else if (failureMessage !== undefined) {
        row.mainAgent!.failure = { error: 'error', message: failureMessage }
      }
      row.stateStartedAt = row.mainAgent!.stateStartedAt = at(i) + turn
      trigger.observe(movedToDone({ paneKey: pane.paneKey }))
      return Promise.resolve(trigger.awaitLimitSwitch(pane.paneKey, row.stateStartedAt))
    }
  }
}
