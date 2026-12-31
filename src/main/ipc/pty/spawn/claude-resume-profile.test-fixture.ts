import { claudeTerminalPaneAccount } from '../../../runtime/session-lifecycle/projection/claude-terminal-pane-account'
import { prepareClaudeTerminal } from './claude-kept-resume'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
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
