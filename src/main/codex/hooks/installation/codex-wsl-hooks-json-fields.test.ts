import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recordHookRemoval } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { runAsWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import {
  installManagedHooksIntoWslRuntime,
  refreshWslRuntimeUserHooks
} from './codex-hook-wsl-runtime'
import type { CodexWslRuntimeHookInstallPlan } from './codex-wsl-hook-install-plan'

// The grant asks the distro's own Codex.
vi.mock('../../trust/grants/codex-hook-trust-grant', () => ({
  grantManagedCodexHookTrust: async () => ({ lane: 'rpc' })
}))

let rootDir: string
let plan: CodexWslRuntimeHookInstallPlan

beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-hooks-json-')))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(rootDir, 'user-data'))
  const home = join(rootDir, '.codex')
  mkdirSync(home)
  plan = {
    configPath: join(home, 'hooks.json'),
    tomlPath: join(home, 'config.toml'),
    scriptPath: join(home, '.orca', 'agent-hooks', 'codex-hook.sh'),
    commandScriptPath: '/home/dev/.codex/.orca/agent-hooks/codex-hook.sh',
    trustConfigPath: '/home/dev/.codex/hooks.json',
    wslDistro: 'Ubuntu',
    linuxRuntimeHome: '/home/dev/.codex'
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(rootDir, { recursive: true, force: true })
})

it('cancels a queued WSL install on master Off but preserves a new launch across native Off', async () => {
  const user = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}}'
  writeFileSync(plan.configPath, user)
  const launch = () => runAsWslUserAct('Ubuntu', () => installManagedHooksIntoWslRuntime(plan))
  const gate = Promise.withResolvers<void>()
  const writer = runExclusivelyForCodexTrustConfig(plan.tomlPath, () => gate.promise)
  const queued = launch()
  recordHookRemoval(undefined, Promise.resolve())
  gate.resolve()
  await Promise.all([writer, queued])
  expect(readFileSync(plan.configPath, 'utf8')).toBe(user)

  const fresh = launch()
  recordHookRemoval(['codex'], Promise.resolve())
  await fresh
  expect(readFileSync(plan.configPath, 'utf8')).toContain('codex-hook.sh')
})

it.each([
  { pass: 'install', run: installManagedHooksIntoWslRuntime },
  { pass: 'refresh', run: refreshWslRuntimeUserHooks }
])("$pass keeps the other fields of the user's hooks.json", async ({ run }) => {
  const userHook = { hooks: [{ type: 'command', command: 'echo hi' }] }
  writeFileSync(
    plan.configPath,
    JSON.stringify({ description: 'mine', extra: { a: 1 }, hooks: { Stop: [userHook] } })
  )

  await run(plan)

  const saved = JSON.parse(readFileSync(plan.configPath, 'utf-8'))
  expect(saved).toMatchObject({ description: 'mine', extra: { a: 1 } })
  expect(saved.hooks.Stop).toContainEqual(userHook)
})
