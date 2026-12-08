import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HERMES_PLUGIN_NAME } from '../../../hermes/hermes-managed-plugin-source'
import { getManagedAgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { RuntimeClientSettingsController } from './runtime-client-settings'

const detectCli = vi.hoisted(() => vi.fn())

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))
// Only the CLI lookup is faked: the real reconcile and Hermes installer write the plugin.
vi.mock('../../../agent-hooks/installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: detectCli
}))

describe('saving Hermes Arguments', () => {
  const originalHermesHome = process.env.HERMES_HOME
  let root = ''

  afterEach(() => {
    if (originalHermesHome === undefined) {
      delete process.env.HERMES_HOME
    } else {
      process.env.HERMES_HOME = originalHermesHome
    }
    rmSync(root, { recursive: true, force: true })
    vi.clearAllMocks()
  })

  /** A Hermes home with an empty `work` profile, and a store holding default settings. */
  function setup() {
    root = mkdtempSync(join(tmpdir(), 'orca-hermes-arguments-'))
    process.env.HERMES_HOME = root
    const work = join(root, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    detectCli.mockResolvedValue({ hermes: { state: 'found' } })
    let stored: GlobalSettings = getDefaultSettings('/home/user')
    const store = {
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        stored = { ...stored, ...updates }
        return stored
      },
      runDurableMutation: <T>(mutate: () => { value: T }) => Promise.resolve(mutate().value)
    }
    return { work, controller: new RuntimeClientSettingsController(store) }
  }

  it("gives the profile they now select Orca's plugin, without a restart", async () => {
    const { work, controller } = setup()
    await controller.mutateAgentLaunch({
      type: 'user-arguments',
      agent: 'hermes',
      value: '-p work'
    })
    // The save does not wait for the reconcile, whose first run lazily imports the hook installers.
    await vi.waitFor(
      () => expect(existsSync(join(work, 'plugins', HERMES_PLUGIN_NAME, '__init__.py'))).toBe(true),
      { timeout: 10_000 }
    )
    expect(readFileSync(join(work, 'config.yaml'), 'utf-8')).toContain(HERMES_PLUGIN_NAME)
    // Only Hermes is reconciled.
    expect(detectCli).toHaveBeenCalledTimes(1)
    expect(detectCli.mock.calls[0][0]).toEqual([getManagedAgentHookTarget('hermes')])

    // Saves that leave the profile where it is start no install.
    await controller.mutateAgentLaunch({
      type: 'user-arguments',
      agent: 'hermes',
      value: '--yolo -p work'
    })
    await controller.mutateAgentLaunch({ type: 'user-arguments', agent: 'codex', value: '-p x' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(detectCli).toHaveBeenCalledTimes(1)
  })

  it('installs the plugin when an older client saves the Arguments through settings.update', async () => {
    const { work, controller } = setup()
    await controller.update({ agentDefaultArgs: { hermes: '-p work' } })
    expect(existsSync(join(work, 'plugins', HERMES_PLUGIN_NAME, '__init__.py'))).toBe(true)
    expect(detectCli.mock.calls[0][0]).toEqual([getManagedAgentHookTarget('hermes')])
  })
})
