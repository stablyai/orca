import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  noCodexResumeLaunch,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch
} from '../host-env/codex-resume'
import type { PrepareCodexResumeHomeArgs, PreparedCodexResumeHome } from '../host-env/codex-resume'
import type { RuntimeCodexRestartEntry } from '../host-env/codex-restart-runtime'
import { makeRuntimePtySpawnTestDeps } from './spawn-preflight-test-deps-fixture'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { createRuntimePtySpawnState } from './spawn-state'

const THREAD_ID = '00000000-0000-4000-8000-000000000786'
const OLD_HOME = 'C:\\tmp\\repo\\codex-old'
const NEW_HOME = 'C:\\tmp\\repo\\codex-new'
const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  vi.restoreAllMocks()
})

function makeSpawnContext(
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null,
  initialSelectedCodexHome: string
) {
  let selectedCodexHome = initialSelectedCodexHome
  const deps = {
    ...makeRuntimePtySpawnTestDeps(),
    getSettings: () => ({
      ...getDefaultSettings('/tmp'),
      codexShareHistoryAcrossAccounts: true
    }),
    getSelectedCodexHomePath: () => selectedCodexHome,
    prepareCodexResumeHome,
    resolveCodexResumeLaunch,
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome
  }
  const ctx = createRuntimePtySpawnState(deps, {
    cols: 80,
    rows: 24,
    worktreeId: 'repo::/tmp/repo',
    cwd: 'C:\\tmp\\repo',
    launchAgent: 'codex',
    command: `codex resume ${THREAD_ID}`,
    resumeProviderSession: {
      key: 'session_id',
      id: THREAD_ID,
      transcriptPath: join(
        OLD_HOME,
        'sessions',
        '2026',
        '12',
        '04',
        `rollout-2026-12-04T00-00-00-${THREAD_ID}.jsonl`
      )
    },
    env: {}
  })
  const entry: RuntimeCodexRestartEntry = {
    resumeOnSelectedAccount: true,
    windowsExitedRestart: {
      replacesPtyId: 'pty-old',
      wsl: false,
      homeRoute: 'account-home',
      originalHomePaths: [OLD_HOME],
      providerSession: {
        key: 'session_id',
        id: THREAD_ID,
        transcriptPath: join(
          OLD_HOME,
          'sessions',
          '2026',
          '12',
          '04',
          `rollout-2026-12-04T00-00-00-${THREAD_ID}.jsonl`
        )
      }
    }
  }
  return {
    ctx,
    entry,
    setSelectedCodexHome: (home: string) => {
      selectedCodexHome = home
    }
  }
}

describe('Windows Codex restart after-exit preparation retries', () => {
  it('reuses a prepared writer hold and preparation when provider options rebuild', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const releaseHold = vi.fn(async () => {})
    const prepareCodexResumeHome = vi.fn(
      ({ providerSession }: PrepareCodexResumeHomeArgs): PreparedCodexResumeHome | null =>
        providerSession
          ? {
              providerSession,
              preparation: Promise.resolve({
                outcome: 'resume',
                codexHomePath: NEW_HOME,
                releaseWindowsWriterHold: releaseHold
              })
            }
          : null
    )
    const { ctx, entry } = makeSpawnContext(prepareCodexResumeHome, NEW_HOME)

    await prepareRuntimePtySpawn(ctx, entry)
    expect(prepareCodexResumeHome).toHaveBeenCalledTimes(1)
    expect(ctx.releaseWindowsWriterHold).toBe(releaseHold)

    await prepareRuntimePtySpawn(ctx, entry)
    expect(prepareCodexResumeHome).toHaveBeenCalledTimes(1)
    expect(ctx.releaseWindowsWriterHold).toBe(releaseHold)
  })

  it('replaces a kept-old outcome when a retried preparation moves to the selected account', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const releaseHold = vi.fn(async () => {})
    let accountRestartCalls = 0
    const prepareCodexResumeHome = vi.fn(
      ({
        providerSession,
        accountRestart
      }: PrepareCodexResumeHomeArgs): PreparedCodexResumeHome | null => {
        if (!providerSession) {
          return null
        }
        if (!accountRestart) {
          return {
            providerSession,
            preparation: Promise.resolve({ outcome: 'resume', codexHomePath: OLD_HOME })
          }
        }
        accountRestartCalls += 1
        return {
          providerSession,
          preparation: Promise.resolve(
            accountRestartCalls === 1
              ? {
                  outcome: 'resume' as const,
                  codexHomePath: OLD_HOME,
                  windowsRestartKeptOldAccount: true as const
                }
              : {
                  outcome: 'resume' as const,
                  codexHomePath: NEW_HOME,
                  releaseWindowsWriterHold: releaseHold
                }
          )
        }
      }
    )
    const { ctx, entry, setSelectedCodexHome } = makeSpawnContext(prepareCodexResumeHome, OLD_HOME)

    await prepareRuntimePtySpawn(ctx, entry)
    expect(ctx.codexRestartKeptOldAccount).toBe(true)

    setSelectedCodexHome(NEW_HOME)
    await prepareRuntimePtySpawn(ctx, entry)
    expect(accountRestartCalls).toBe(2)
    expect(ctx.codexRestartKeptOldAccount).toBeUndefined()
    expect(ctx.releaseWindowsWriterHold).toBe(releaseHold)
  })

  it('lets an unverifiable after-exit resume use the launcher fresh-start recovery', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const prepareCodexResumeHome = vi.fn(
      ({ providerSession }: PrepareCodexResumeHomeArgs): PreparedCodexResumeHome | null =>
        providerSession
          ? {
              providerSession,
              preparation: Promise.resolve({ outcome: 'fresh', claimedCodexProvenance: true })
            }
          : null
    )
    const { ctx, entry } = makeSpawnContext(prepareCodexResumeHome, NEW_HOME)

    await prepareRuntimePtySpawn(ctx, entry)

    expect(prepareCodexResumeHome).toHaveBeenCalledTimes(1)
    expect(ctx.launchCommand).toBe('codex')
    expect(ctx.codexResumeArgvDropped).toBe(true)
    expect(ctx.agentResumeUnavailable).toBe(true)
    expect(ctx.codexResumeUnavailable).toBe(true)
    expect(ctx.codexRestartKeptOldAccount).toBeUndefined()
  })
})
