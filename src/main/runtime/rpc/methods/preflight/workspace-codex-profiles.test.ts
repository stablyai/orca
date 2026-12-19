import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { codexProfileHomeBinding } from '../../../../codex/configuration/homes/codex-profile-home-binding'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { readWorkspaceCodexProfiles } from './workspace-codex-profiles'

const homedirOverride = vi.hoisted(() => vi.fn<() => string | undefined>())
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof NodeOs>()
  return { ...os, homedir: () => homedirOverride() ?? os.homedir() }
})

it('rejects a catalog collected from an account selected only during the lookup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-profile-catalog-'))
  homedirOverride.mockReturnValue(root)
  try {
    const home = join(root, 'account-a')
    const otherHome = join(root, 'account-b')
    await mkdir(home)
    await mkdir(otherHome)
    await writeFile(join(home, 'work.config.toml'), 'model = "test"\n')
    await writeFile(join(otherHome, 'other.config.toml'), 'model = "test"\n')
    let settings = { ...getDefaultSettings(root), activeCodexManagedAccountId: 'account-a' }
    const listeners = new Set<Parameters<NonNullable<RuntimeStore['onSettingsChanged']>>[0]>()
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => settings,
        onSettingsChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      })
    )
    vi.spyOn(runtime, 'resolveAgentDetectionHost').mockResolvedValue({ kind: 'local' })
    const select = (accountId: string) => {
      const updates = { activeCodexManagedAccountId: accountId }
      settings = { ...settings, ...updates }
      listeners.forEach((listener) => listener(updates, settings))
    }
    const resolvedHome = { variable: 'CODEX_HOME', path: home }
    vi.spyOn(runtime, 'resolveStructuredAgentAccountHome')
      .mockImplementationOnce(async () => {
        select('account-b')
        await Promise.resolve()
        select('account-a')
        return { variable: 'CODEX_HOME', path: otherHome }
      })
      .mockResolvedValue(resolvedHome)

    const initialListenerCount = listeners.size
    await expect(readWorkspaceCodexProfiles({}, { runtime })).rejects.toThrow(
      'The active Codex account changed while loading its profiles.'
    )
    await expect(readWorkspaceCodexProfiles({}, { runtime })).resolves.toEqual({
      profiles: ['work'],
      profileHomeBinding: codexProfileHomeBinding(home, 'account-a')
    })
    expect(listeners.size).toBe(initialListenerCount)
  } finally {
    homedirOverride.mockReset()
    await rm(root, { recursive: true, force: true })
  }
})
