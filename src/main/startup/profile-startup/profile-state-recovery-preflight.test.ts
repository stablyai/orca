import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as env from '../../../shared/app-lifecycle/app-environment'
import { PROFILE_STATE_DESKTOP_RECOVERY_FLAG } from '../../../shared/orca-profiles/profile-state-recovery-command'

const box = vi.hoisted((): { shown: { title: string } | null; errorTitle: string | null } => ({
  shown: null,
  errorTitle: null
}))
vi.mock('electron', () => ({
  app: {
    isReady: () => true,
    whenReady: async () => {},
    exit: () => {},
    getPreferredSystemLanguages: () => ['ja-JP'],
    getPath: () => '/tmp'
  },
  dialog: {
    showMessageBox: async (o: { title: string }) => void (box.shown = o),
    showErrorBox: (title: string) => void (box.errorTitle = title)
  }
}))

let saved: env.AppEnvironment | null = null
const originalPlatform = process.platform
// Real startup runs these preflights before setAppEnvironment (main-process-preflight.ts:116 vs :196); shared test setup installs one.
beforeEach(() => {
  vi.resetModules()
  box.shown = null
  box.errorTitle = null
  saved = env.hasAppEnvironment() ? env.getAppEnvironment() : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Clears setup-installed AppEnvironment to reproduce pre-setAppEnvironment startup.
  env.setAppEnvironment(null as unknown as env.AppEnvironment)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.unstubAllEnvs()
  if (saved) {
    env.setAppEnvironment(saved)
  }
})

it('failed desktop recovery dialog is in the system language', async () => {
  expect(env.hasAppEnvironment()).toBe(false)
  const { runProfileStateRecoveryPreflight } = await import('./profile-state-recovery-preflight')
  runProfileStateRecoveryPreflight(['orca', PROFILE_STATE_DESKTOP_RECOVERY_FLAG, 'not json'])
  await vi.waitFor(() => expect(box.shown).not.toBeNull())
  expect(box.shown!.title).toBe('Orca はこのプロファイルの復旧を完了できませんでした')
})

it('early Linux startup failure dialog is in the system language', async () => {
  expect(env.hasAppEnvironment()).toBe(false)
  for (const k of 'ORCA_BACKGROUND_LAUNCH ORCA_ORCAD_SIDECAR ORCA_E2E_HEADLESS ORCA_E2E_HEADFUL'.split(
    ' '
  )) {
    vi.stubEnv(k, '')
  }
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  const { handleMainProcessPreflightFailure } = await import('../main-process-preflight-failure')
  handleMainProcessPreflightFailure(new Error('early failure'))
  await vi.waitFor(() => expect(box.errorTitle).not.toBeNull())
  expect(box.errorTitle).toBe('Orca を起動できませんでした')
})
