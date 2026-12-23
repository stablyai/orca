import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { ptyHookSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import type { LocalAgentHookFootprint } from '../../../agent-hooks/installation/local-agent-hook-footprint'
import { installManagedAgentHooks } from '../../../agent-hooks/installation/managed-agent-hook-controls'
import {
  pluginAgents,
  waitingPlugins
} from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { openCodeHookService } from '../../../opencode/status-hooks/hook-service'
import { quitTeardownStartGate } from '../../../startup/quit/quit-teardown-start-gate'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { runPtySpawn } from '../spawn/spawn-operation'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-late-plugin-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  waitingPlugins.clear()
  quitTeardownStartGate.resetForTests()
  rmSync(root, { recursive: true, force: true })
})

const cases: { change: string; patch?: Partial<GlobalSettings>; installed: boolean }[] = [
  { change: 'nothing else', installed: true },
  { change: 'hooks turned off', patch: { agentStatusHooksEnabled: false }, installed: false },
  { change: 'quit', installed: false }
]

it.each(cases)(
  'catches up a terminal published after an undecided profile check and $change',
  async ({ change, patch, installed }) => {
    const settings = getDefaultSettings(root)
    const getSettings = () => settings
    const footprint = Promise.withResolvers<LocalAgentHookFootprint>()
    const proof = startAgentHookBirthProof(
      { profileBornThisLoad: true, getSettings, updateSettingsAndFlush: async () => {} },
      { isServeMode: false, rootTrace: 'absent', readFootprint: () => footprint.promise }
    )
    const file = join(root, 'plugins', 'orca-opencode-status.js')
    const state = createRuntimePtySpawnState(
      { ...makeRuntimePtySpawnTestDeps(), getSettings },
      { cols: 80, rows: 24, cwd: root }
    )
    vi.spyOn(state.provider, 'spawn').mockResolvedValue({ id: 'late' })
    await runPtySpawn({
      state,
      prepare: async () => {
        expect(ptyHookSettings(getSettings, false).awaitingHookDecision).toBe(true)
        openCodeHookService.buildPtyEnv('late', undefined, root, 'waiting')
        footprint.resolve('present')
        await proof
        await installManagedAgentHooks(settings, { agents: pluginAgents, birthProof: true })
        expect(existsSync(file)).toBe(false)
        Object.assign(settings, patch)
        if (change === 'quit') {
          quitTeardownStartGate.tryStart({ preventDefault: () => {} })
        }
      },
      facts: () => ({ sessionId: 'late', paneKey: null }),
      commit: async () => ({ kind: 'committed', result: state.result })
    })
    await new Promise((resolve) => setImmediate(resolve))
    await vi.dynamicImportSettled()
    expect(existsSync(file)).toBe(installed)
    expect(waitingPlugins.has('late')).toBe(!installed)
  }
)
