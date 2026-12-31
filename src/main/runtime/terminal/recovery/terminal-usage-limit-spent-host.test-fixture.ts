import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { effectiveProviderCooldowns } from '#shared/settings/account-fallback-cooldowns'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { onwardAdapterMethods } from '../../../providers/accounts/automatic-switch-onward'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import { vi } from 'vitest'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { antigravityHostAccountHome } from '../../../antigravity/acp/antigravity-host-acp'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { makeReading } from '../../../providers/accounts/automatic-switch.test-fixture'
import * as managedSwitch from '../../../providers/accounts/automatic-account-switch'
import { switchAntigravityAfterLimit } from '../../../providers/accounts/automatic-antigravity-account-switch'
import type * as agyFixture from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { offHostLimitRecorder } from './terminal-usage-limit-cooldown'
import * as detect from './terminal-usage-limit-detect'
import type { makeRow } from './terminal-usage-limit.test-fixture'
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
  o: PaneRestartOptions & { keepsAccount?: () => boolean }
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
  isEnabled: (agent: string) => boolean
  NOW: number
  B_CD: number
}) {
  const { o, root, order, homes, panes, paneAccts, rows, store, agy, agyReadings, isEnabled, now } =
    input
  const { NOW, B_CD } = input
  const { provider } = o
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
  const mover = paneRestartMover(isEnabled, panes, rows, o.delivery, o.afterStop)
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
          cachedAntigravityAccounts: () => []
        }
      : agyReadings && isAgy
        ? {
            cachedAccountUsage: () => new Map(),
            cachedUsageRevision: input.usageRevision,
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
      keepsAccount: o.keepsAccount,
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
      noteRestarted: (ptyId, acct) => paneAccts.set(ptyId, acct)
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
    now
  })
  return { trigger, hostAccount, noteOffHostLimit, runFacts, switchSpy }
}

export function installSpentClaudeAccounts(
  root: string,
  order: readonly string[],
  homes: Map<string, string>,
  getSettings: () => GlobalSettings,
  now: number
) {
  const credentials = JSON.stringify({
    claudeAiOauth: {
      accessToken: 't',
      refreshToken: 'r',
      expiresAt: now + 3_600_000,
      refreshTokenExpiresAt: now + 86_400_000
    }
  })
  const router = new ClaudeProfileRouter({
    getSettings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  getSettings().claudeManagedAccounts = order.map((id) => {
    const home = router.accountHome(id)
    homes.set(id, home)
    mkdirSync(home, { recursive: true })
    const oauthAccount = { emailAddress: `${id}@x.invalid`, organizationUuid: `o-${id}` }
    writeFileSync(claudeStateFile(home, root), JSON.stringify({ oauthAccount }))
    writeFileSync(join(home, '.credentials.json'), credentials)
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
}

export function antigravityReading(updatedAt: number, end: number) {
  const session = {
    id: 'gemini-5h',
    name: 'Gemini · 5h',
    group: 'Gemini',
    usedPercent: 0,
    windowMinutes: 300,
    resetsAt: updatedAt + 5 * 60 * 60_000,
    resetDescription: null
  }
  const weekly = {
    id: 'gemini-weekly',
    name: 'Gemini · Weekly',
    group: 'Gemini',
    usedPercent: 64,
    windowMinutes: 10_080,
    resetsAt: end,
    resetDescription: null
  }
  return {
    provider: 'antigravity' as const,
    session,
    weekly,
    buckets: [session, weekly],
    updatedAt,
    error: null,
    status: 'ok' as const
  }
}
