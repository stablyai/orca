import type {
  Batch,
  Pick
} from '../../../runtime/agent-session/installation/manual-switch-selection'
import { discoverWaitingPanes } from '../../../runtime/agent-session/installation/manual-switch-waiting-panes'
import { PaneStartStatuses } from '../../../runtime/terminal/surface/pane-start-statuses'
import {
  continueKeptPane,
  keptPaneAccount
} from '../../../runtime/rpc/methods/accounts/kept-pane-account'
import { resumeAccountErrors } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import type { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { claudeTerminalPaneAccount } from '../../../runtime/session-lifecycle/projection/claude-terminal-pane-account'
import { prepareClaudeTerminal } from './claude-kept-resume'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { getDaemonBashShellReadyRcfileContent } from '../../../daemon/shell-readiness/daemon-bash-shell-ready-rcfile'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
export function checkProfile(root: string, options: PtySpawnOptions, a: string, b: string) {
  const rc = join(root, 'rc')
  writeFileSync(rc, getDaemonBashShellReadyRcfileContent())
  writeFileSync(
    join(root, 'claude'),
    '#!/bin/bash\necho "account=${CLAUDE_CONFIG_DIR-unset} token=$CLAUDE_CODE_OAUTH_TOKEN"\n',
    { mode: 0o755 }
  )
  writeFileSync(
    join(root, '.bash_profile'),
    'export PATH="$HOME:$PATH" CLAUDE_CONFIG_DIR="$HOME/mine" CLAUDE_CODE_OAUTH_TOKEN=from-profile\n'
  )
  const output = execFileSync('/bin/bash', ['--noprofile', '--rcfile', rc, '-i'], {
    input: `${options.command}\n${options.command}\nclaude new\nexit\n`,
    stdio: ['pipe', 'pipe', 'ignore'],
    encoding: 'utf8',
    env: {
      ...options.env,
      PATH: '/usr/bin:/bin',
      HOME: root,
      ORCA_CLAUDE_USER_CONFIG_DIR: join(root, 'mine')
    }
  })
  expect(output.split('\n').filter((s) => s.includes('account='))).toEqual([
    a ? `account=${a} token=` : 'account=unset token=from-profile',
    `account=${b} token=`,
    `account=${b} token=`
  ])
}

export async function checkRows(
  session: AgentProviderSessionMetadata,
  home: string,
  system: string
) {
  const deps = makeRuntimePtySpawnTestDeps('/bin/bash')
  const paneSleep = { ptyId: 'p', incarnationId: 'i' }
  const identity = {
    providerSession: session,
    providerSessionOnly: true,
    paneKey: 'pane',
    paneSleep
  }
  const rows = [
    identity,
    { ...identity, paneKey: 'unknown', providerSession: { ...session, transcriptPath: undefined } }
  ]
  let warm = true
  let persisted: string | null | undefined
  const restartedClaudePanes = new Map()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: identity-only reads stop before the host folder or hook lookup.
  const rt = {
    restartedClaudePanes,
    persistedPaneAccounts: {
      match: () =>
        persisted === undefined
          ? { matched: false, hasRecord: false }
          : { matched: true, accountId: persisted }
    }
  } as unknown as Parameters<typeof claudeTerminalPaneAccount>[0]
  const terminal = {
    warm: async () => warm,
    resumePaneAccount: (pane: Parameters<typeof claudeTerminalPaneAccount>[1]) =>
      claudeTerminalPaneAccount(
        rt,
        pane,
        () => {
          throw new Error('unexpected folder lookup')
        },
        true
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only status rows and the terminal identity reader are used in preflight.
  deps.runtime = {
    parts: {
      agents: { getAgentRowsForProviderSession: () => rows },
      usageLimits: {
        getAutomaticSwitchRuntime: () => ({ adapters: new Map([['claude', { terminal }]]) })
      }
    }
  } as unknown as OrcaRuntimeService
  const check = async (extra: object = {}, wsl = false) => {
    const ctx = createRuntimePtySpawnState(deps, {
      cols: 80,
      rows: 24,
      launchAgent: 'claude',
      resumeProviderSession: session,
      ...extra
    })
    if (wsl) {
      ctx.expectedWslDistro = 'Ubuntu'
    }
    await prepareClaudeTerminal(ctx)
    return ctx.claudeAuth?.configDir
  }
  expect(await check()).toBe(home)
  persisted = null
  expect(await check()).toBe(system)
  persisted = undefined
  restartedClaudePanes.set('p', { session: { ...session, id: 'stale' }, accountId: 'b' })
  expect(await check()).toBe(home)
  restartedClaudePanes.set('p', { session, accountId: 'b' })
  expect(await check()).toBeUndefined()
  restartedClaudePanes.clear()
  rows[1].providerSession = {
    ...session,
    transcriptPath: session.transcriptPath?.replace(home, system)
  }
  await expect(check()).rejects.toMatchObject({ reason: 'cannot_check' })
  warm = false
  await expect(check()).rejects.toMatchObject({ reason: 'cannot_check' })
  expect(await check({ connectionId: 'ssh' })).toBeUndefined()
  expect(await check({}, true)).toBeUndefined()
  expect(await check({ assertManualResume: () => {} })).toBeUndefined()
}

export async function checkNamedPane(
  accounts: ReturnType<ReturnType<typeof createClaudeAccountRouting>['install']>,
  providerSession: { id: string; transcriptPath: string },
  pick: (by: 'person' | 'automatic', keep?: boolean) => void,
  stubPlatform: (platform: NodeJS.Platform) => void,
  resume: (pane: string) => ReturnType<typeof assemblePtySpawnLaunchOptions>
) {
  const originalPlatform = process.platform
  const { id, transcriptPath: original } = providerSession
  const home = accounts.homeA.path
  // One press names this pane, this conversation and b; anything else by then starts nothing.
  const paneKey = `tab:${id}`
  const press = { worktreeId: 'w', paneKey, conversationId: id, sessionId: id }
  const started = vi.fn(async (): Promise<{ id: string } | null> => null)
  const running = new PaneStartStatuses(() => {})
  const refused = new PaneStartStatuses(() => {})
  refused.set(paneKey, { status: 'failed', reason: resumeAccountErrors.removed })

  const paneWith = (mainAgent?: object) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pane's row, saved record and start status are all these calls read.
    ({
      parts: {
        agents: {
          getAgentStatusRowsForPane: () => [
            { agentType: 'claude', providerSession, paneKey, stateStartedAt: 2, mainAgent }
          ],
          getAgentRowsForProviderSession: () => []
        },
        host: {
          requireStore: () => ({
            getSettings: () => accounts.settings,
            getWorkspaceSession: () => ({
              sleepingAgentSessionsByPaneKey: { [paneKey]: { worktreeId: 'w', providerSession } }
            })
          })
        },
        records: { paneStarts: { startStatuses: mainAgent ? running : refused } },
        restoredPanes: { ensureRestoredPaneStarted: started }
      }
    }) as unknown as OrcaRuntimeService
  pick('automatic')
  await expect(continueKeptPane(paneWith(), { ...press, accountId: 'b' }, false)).rejects.toThrow()
  await expect(continueKeptPane(paneWith(), { ...press, accountId: null }, false)).rejects.toThrow()
  pick('person', true)
  await expect(continueKeptPane(paneWith(), { ...press, accountId: 'a' }, false)).rejects.toThrow()
  expect(started).not.toHaveBeenCalled()
  // Move all counts it and starts it the ordinary way, though accepting ended Keep.
  const waiting: Batch = { rows: new Map() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery reads only these fields of the pick.
  discoverWaitingPanes({ runtime: paneWith(), provider: 'claude', route: 'b' } as Pick, waiting)
  const inspect = waiting.rows.get(`waiting:${paneKey}`)!
  expect(await inspect()).toMatchObject({ key: id, live: false })
  pick('person')
  const run = (await inspect(true))!.run!
  started.mockImplementationOnce(async () => {
    refused.clear(paneKey)
    return { id: 'moved' }
  })
  expect(await run()).toBeUndefined()
  // A start that fails for another reason, or never answers, has not moved it.
  refused.set(paneKey, { status: 'failed', reason: 'spawn failed' })
  started.mockRejectedValueOnce(new Error('spawn failed'))
  expect(await run()).toBe('unconfirmed')
  vi.useFakeTimers()
  started.mockReturnValueOnce(new Promise(() => {}))
  const stuck = run()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await stuck).toBe('unconfirmed')
  vi.useRealTimers()
  expect(started).toHaveBeenCalledTimes(3)
  started.mockClear()
  refused.set(paneKey, { status: 'failed', reason: resumeAccountErrors.removed })
  pick('person', true)
  const pinned = async () => {
    const { spawnOptions, applyTeamRules } = await resume(paneKey)
    expect(spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBe(accounts.homeB.path)
    pick('automatic')
    expect(() => applyTeamRules(spawnOptions)).toThrow('could not verify')
    return null
  }
  started.mockImplementationOnce(pinned)
  await continueKeptPane(paneWith(), { ...press, accountId: 'b' }, false)
  pick('person', true)
  // A gateway's 401 on b's own terminal is no sign-out of b.
  providerSession.transcriptPath = original.replace(home, accounts.homeB.path)
  const gateway401 = {
    outcome: 'failure',
    failure: { error: 'authentication_failed', message: 'API Error: 401 bad gateway' }
  }
  expect(await keptPaneAccount(paneWith(gateway401), paneKey)).toBeNull()
  // Named without its credentials, b is not back, so a refused terminal does not start by itself.
  stubPlatform('linux')
  expect(await keptPaneAccount(paneWith(), paneKey)).toBeNull()
  writeFileSync(join(accounts.homeB.path, '.credentials.json'), '{}')
  expect(await keptPaneAccount(paneWith(), paneKey)).toMatchObject({ state: 'signed_in' })
  stubPlatform(originalPlatform)
  providerSession.transcriptPath = original
}
