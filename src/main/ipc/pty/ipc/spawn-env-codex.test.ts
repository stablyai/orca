import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { assemblePtyIpcSpawnCodexEnv } from './spawn-env-codex'
import { createPtyIpcSpawnState } from './spawn-state'
import type { PtySpawnIpcDeps } from './spawn-types'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { resolveCodexResumeLaunch } from '../host-env/codex-resume'

vi.mock('../../../codex/history/index/codex-state-db-backfill-recovery', () => ({
  ensureCodexStateDbBackfillRecoveryStarted: async () => {}
}))

it.each(['resume', 'fresh'] as const)(
  'uses final %s provenance for the saved launch config after provisional fresh inspection',
  async (outcome) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-provisional-config-'))
    try {
      const home = join(root, 'codex')
      const id = '00000000-0000-4000-8000-000000000726'
      const command = `codex resume ${id}`
      const providerSession = { key: 'session_id' as const, id }
      const config = {
        agentCommand: command,
        agentArgs: '--teammate-mode auto',
        agentEnv: { SYNTHETIC_LAUNCH: 'configured' }
      }
      const preparedEnv = { ...config.agentEnv, ORCA_AGENT_TEAMS_TEAM_ID: 'synthetic-leader' }
      const deps: PtySpawnIpcDeps = {
        ...makeRuntimePtySpawnTestDeps(),
        getSettings: undefined,
        transitionSpawnHiddenRendererPtyDeliveryState: () => {},
        syncPtyBackgroundedDelivery: () => {},
        stopReplacedPty: async () => {
          throw new Error('provenance inspection cannot stop a terminal')
        },
        getSelectedCodexHomePath: () => home,
        resolveCodexResumeLaunch,
        prepareCodexResumeHome: ({ accessCheckOnly }) => ({
          providerSession,
          preparation: Promise.resolve(
            accessCheckOnly || outcome === 'fresh'
              ? { outcome: 'fresh' as const, claimedCodexProvenance: true }
              : { outcome: 'resume' as const, codexHomePath: home }
          )
        })
      }
      const ctx = createPtyIpcSpawnState(deps, {
        cols: 80,
        rows: 24,
        command,
        launchAgent: 'codex',
        launchConfig: config,
        resumeProviderSession: providerSession,
        sessionId: 'synthetic-codex-config'
      })
      ctx.effectiveSessionId = ctx.args.sessionId
      // The previous spawn phase refreshed the Teams environment for this pane.
      ctx.effectiveLaunchConfig = { ...config, agentEnv: preparedEnv }
      ctx.cwd = root
      ctx.baseEnv = { HOME: root, CODEX_HOME: home, ...preparedEnv }
      ctx.deps = {
        ...deps,
        prepareCodexResumeHome: (args) =>
          deps.prepareCodexResumeHome({ ...args, accessCheckOnly: true })
      }
      await assemblePtyIpcSpawnCodexEnv(ctx)
      expect(ctx.launchCommand).toBe('codex')
      expect(ctx.effectiveLaunchConfig?.agentCommand).toBe('codex')

      ctx.deps = deps
      await assemblePtyIpcSpawnCodexEnv(ctx)
      expect(ctx.codexResumeLaunch.droppedResumeArgv).toBe(outcome === 'fresh')
      expect(ctx.launchCommand).toBe(outcome === 'resume' ? command : 'codex')
      expect(ctx.effectiveLaunchConfig).toEqual({
        ...config,
        agentEnv: preparedEnv,
        agentCommand: outcome === 'resume' ? command : 'codex'
      })
      expect(config.agentCommand).toBe(command)
      expect(config.agentEnv).toEqual({ SYNTHETIC_LAUNCH: 'configured' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
