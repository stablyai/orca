import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from '../../../agent-launch/access/account-access-config.test-fixture'
import { AGENT_IDENTITY_ENV_KEYS } from '../../../agent-launch/access/project-agent-access-environment'
import { createCodexSessionResumeLaunchPreparation } from '../../../codex/history/resume/codex-session-resume-launch-preparation'
import * as accounts from '../../../codex/configuration/homes/codex-pane-account-registry'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ptyAgentAccessCheck } from '../spawn/agent-access-check'
import {
  prepareWindowsCodexAccountRestart,
  rememberWindowsFallbackLockProvenPty
} from './codex-restart-runtime'
import type { PrepareCodexResumeHomeArgs } from './codex-resume'

vi.mock('../../../agent-launch/access/agent-access-settings-reader', () => ({
  readAgentAccessFile: vi.fn()
}))

it('inspects the pinned resume home without copying a live rollout before its final bytes arrive', async () => {
  const f = await accountAccessConfigFixture()
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  vi.stubEnv('HOME', f.root)
  vi.stubEnv('CODEX_HOME', join(f.root, 'system'))
  vi.stubEnv('ORCA_USER_DATA_PATH', f.root)
  try {
    const source = join(f.root, 'source')
    const day = join('sessions', '2026', '12', '04')
    const id = '00000000-0000-4000-8000-000000000726'
    const name = `rollout-2026-12-04T00-00-00-${id}.jsonl`
    const transcriptPath = join(source, day, name)
    await mkdir(join(source, day), { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    const { prepareCodexSessionResumeForLaunch } = createCodexSessionResumeLaunchPreparation({
      getSettings: () => getDefaultSettings(f.root),
      getRuntimeHome: () => ({
        getHostCodexHomePathsForSessionDiscovery: () => [source, f.codex],
        getRetainedHostCodexHookHomePaths: () => [source],
        isHostSystemDefaultRealHomeSelected: () => false,
        prepareAccountHistoryForPinnedHome: async () => {},
        resolveSelectedHostAccountCodexHomePathForResume: () => f.codex
      })
    })
    const request = {
      providerSession: { key: 'session_id' as const, id, transcriptPath },
      target: { runtime: 'host' as const },
      useSelectedAccount: true
    }
    expect(
      await prepareCodexSessionResumeForLaunch({ ...request, accessCheckOnly: true })
    ).toMatchObject({ outcome: 'resume', codexHomePath: f.codex })
    await expect(readFile(join(f.codex, day, name), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await appendFile(transcriptPath, '{"late":"final live writer bytes"}\n')
    expect(await prepareCodexSessionResumeForLaunch(request)).toMatchObject({
      outcome: 'resume',
      codexHomePath: f.codex
    })
    expect(await readFile(join(f.codex, day, name), 'utf8')).toBe(
      '{}\n{"late":"final live writer bytes"}\n'
    )
  } finally {
    vi.unstubAllEnvs()
    await f.dispose()
  }
})

it('refuses a denied Windows fallback before stopping and preserves the idle-writer proof for retry', async () => {
  const f = await accountAccessConfigFixture()
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  const platform = process.platform
  const record = vi.spyOn(accounts, 'readCodexPaneAccount').mockResolvedValue({
    selectionKey: 'host',
    accountId: null,
    homeRoute: 'account-home'
  })
  try {
    const denied = join(f.root, 'denied')
    await mkdir(denied)
    const payload = Buffer.from(JSON.stringify({ email: 'denied@example.org' })).toString(
      'base64url'
    )
    await writeFile(
      join(denied, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } })
    )
    const id = '00000000-0000-4000-8000-000000000726'
    const providerSession = {
      key: 'session_id' as const,
      id,
      transcriptPath: join(f.codex, 'sessions', '2026', '12', '04', `rollout-${id}.jsonl`)
    }
    const check = ptyAgentAccessCheck({
      store: f.store,
      cwd: f.cwd,
      agent: 'codex',
      command: `codex resume ${id}`,
      selectedCodexHomePath: f.codex,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false
    })
    let candidates = [f.codex, denied]
    let live = true
    const proofs: boolean[] = []
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const request = {
      replacesPtyId: 'pty-access-fallback-proof',
      resumeProviderSession: providerSession,
      command: `codex resume ${id}`,
      shareHistoryAcrossAccounts: true,
      prepareCodexResumeHome: ({ accountRestart }: PrepareCodexResumeHomeArgs) => ({
        providerSession,
        preparation: (async () => {
          if (!accountRestart) {
            throw new Error('unexpected fallback preparation')
          }
          proofs.push(accountRestart.allowIdlePreStopCheck === true)
          await accountRestart.stop(candidates)
          return { outcome: 'resume' as const, codexHomePath: f.codex }
        })()
      }),
      assertAgentAccess: async (homes?: readonly string[]) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: platform })
        try {
          await check(
            { cols: 80, rows: 24, command: `codex resume ${id}`, launchAgent: 'codex', env: f.env },
            'powershell',
            homes
          )
        } finally {
          Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
        }
      },
      stop: async () => {
        live = false
      },
      hasStopResult: () => !live
    }
    rememberWindowsFallbackLockProvenPty(request.replacesPtyId)
    await expect(prepareWindowsCodexAccountRestart(request)).rejects.toMatchObject({
      code: 'project_agent_access_denied'
    })
    expect(live).toBe(true)
    candidates = [f.codex]
    await expect(prepareWindowsCodexAccountRestart(request)).resolves.toMatchObject({
      prepared: { providerSession }
    })
    expect(live).toBe(false)
    expect(proofs).toEqual([true, true])
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    record.mockRestore()
    vi.unstubAllEnvs()
    await f.dispose()
  }
})
