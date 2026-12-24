import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { antigravityHostAccountHome } from '../../../antigravity/antigravity-host-acp'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { switchAntigravityAfterLimit } from '../../../providers/accounts/automatic-antigravity-account-switch'
import {
  createAgyHarness,
  stopAgyHarnessRateLimits,
  type storedAccount
} from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { offHostLimitRecorder } from './terminal-usage-limit-cooldown'
import { detectAntigravityTerminalUsageLimit } from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

export const SPENT_HOST_NOW = Date.UTC(2026, 11, 24, 18, 0, 0)
export const SPENT_HOST_HOUR = 60 * 60_000
export const B_COOLDOWN = SPENT_HOST_NOW + 3 * SPENT_HOST_HOUR
export const A_RESETS_AT = SPENT_HOST_NOW + 2 * SPENT_HOST_HOUR

const tempDirs: string[] = []
export function makeSpentHostTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

export function cleanupSpentHostHarnesses(): void {
  installClaudeProfileRouter(undefined)
  stopAgyHarnessRateLimits()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function setupAgyTerminalHarness(options: {
  accounts: ReturnType<typeof storedAccount>[]
  selectedAccountId: string | null
  spentIds?: readonly string[]
  paneCount?: number
}) {
  const root = makeSpentHostTempDir('orca-spent-host-agy-')
  const agy = await createAgyHarness(root, {
    selectedAccountId: options.selectedAccountId ?? undefined,
    accounts: options.accounts,
    now: () => SPENT_HOST_NOW
  })
  AGY_HOST_SELECTION.note(
    options.selectedAccountId === null ? { selectedAccountId: null, accounts: [] } : agy.vault()
  )
  let settings: GlobalSettings = {
    ...agy.settings(),
    automaticAccountSwitching: true,
    accountCooldowns: {
      antigravity: Object.fromEntries(
        (options.spentIds ?? []).map((id) => [agyCooldownKey(id, 'gemini'), B_COOLDOWN])
      )
    }
  }
  const store = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<AutomaticAccountSwitchSettings>) => {
      settings = { ...settings, ...patch }
    }
  }
  const paneCount = options.paneCount ?? 1
  const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: paneCount }, (_, i) => ({
    agent: 'antigravity',
    pty: makePty(`pty-agy-${i}`),
    paneKey: paneCount === 1 ? PANE_KEY : `tab-1:leaf-${i + 1}`,
    session: { key: 'conversation_id', id: `conv-agy-${i}` }
  }))
  const paneAccounts = new Map<string, string | null | undefined>(
    panes.map((p) => [p.pty.ptyId, 'a'])
  )
  const rows = new Map(
    panes.map((p) => [
      p.paneKey,
      makeRow({
        agentType: 'antigravity',
        paneKey: p.paneKey,
        model: 'gemini-4-neon-high',
        providerSession: p.session!,
        stateStartedAt: SPENT_HOST_NOW - 1000,
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: SPENT_HOST_NOW - 1000,
          failure: { error: 'error', message: 'Individual quota reached. Resets in 2h0m0s.' }
        }
      })
    ])
  )
  const noteOffHostLimit = vi.fn(offHostLimitRecorder(() => store, 'antigravity'))
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      const nextId = `${ptyId}-next`
      const idx = panes.findIndex((p) => p.pty.ptyId === ptyId)
      if (idx !== -1) {
        panes[idx] = { ...panes[idx]!, pty: makePty(nextId) }
      }
      return { ok: true, ptyId: nextId, followupAccepted: Promise.resolve(true) }
    }
  })
  const switchSpy = vi.fn<AutomaticSwitchAdapter['switch']>((input) =>
    switchAntigravityAfterLimit(input, {
      runtime: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
        requireStore: () => ({ getSettings: () => settings }) as never,
        getUsageRateLimits: () => null,
        onAntigravityAccountSwitched: async () => {
          AGY_HOST_SELECTION.note(agy.vault())
          return {}
        }
      },
      settings: () => settings,
      saveState: (patch) => store.updateSettings(patch),
      flushState: async () => {},
      launchEnvironment: async () => ({ HOME: root }),
      now: () => SPENT_HOST_NOW,
      service: agy.service
    })
  )
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => automaticAccountSwitchAfter(settings, 'antigravity'),
    idle: () => true,
    stateKey: () => 'k',
    targetHold: switchTargetHold(
      'antigravity',
      () => settings,
      () => null
    ),
    followHostMove: followAgyHostMove(
      {
        settings: () => settings,
        isAgyHost: () => true,
        requireStore: () => ({
          getSettings: () => settings,
          updateSettings: (patch) => store.updateSettings(patch)
        })
      },
      AGY_HOST_SELECTION.target
    ),
    switch: switchSpy,
    terminal: {
      agents: ['antigravity'],
      resumes: true,
      limit: detectAntigravityTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: (p) => paneAccounts.get(p.pty.ptyId),
      hostAccount: () => AGY_HOST_SELECTION.current(),
      noteOffHostLimit,
      paneStillMoves: () => true,
      noteRestarted: (ptyId, acct) => paneAccounts.set(ptyId, acct)
    }
  }
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () =>
      new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([['antigravity', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => antigravityHostAccountHome(root),
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => settings.accountCooldowns?.antigravity,
    now: () => SPENT_HOST_NOW
  })
  return {
    agy,
    panes,
    switchSpy,
    noteOffHostLimit,
    settings: () => settings,
    paneAccount: (i = 0) => paneAccounts.get(panes[i]!.pty.ptyId),
    stop: (i = 0) => {
      const paneKey = panes[i]!.paneKey
      trigger.observe(movedToDone({ paneKey }))
      return trigger.awaitLimitSwitch(paneKey, SPENT_HOST_NOW - 1000)
    }
  }
}
