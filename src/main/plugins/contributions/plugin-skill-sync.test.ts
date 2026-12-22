import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginChangeEvent } from '../../../shared/plugins/events/plugin-change-event'
import type * as PlacementModule from './plugin-skill-placement'
import type { PluginSkillPlacementResult } from './plugin-skill-placement'
import { isTransientReadError } from '../artifacts/plugin-skill-folder'
import { installPluginSkillSync, pluginSkillPlan } from './plugin-skill-sync'

const verify = vi.hoisted(() => vi.fn<() => Promise<void>>())
const place = vi.hoisted(() =>
  vi.fn<(...args: [unknown, { signal?: AbortSignal }]) => Promise<PluginSkillPlacementResult>>()
)
const clearCaches = vi.hoisted(() => vi.fn())

vi.mock('../artifacts/plugin-declarative-content-integrity', () => ({
  verifyDeclarativePluginContent: verify
}))
vi.mock('./plugin-skill-placement', async (importOriginal) => ({
  ...(await importOriginal<typeof PlacementModule>()),
  placePluginSkills: place
}))
vi.mock('../../skills/discovery/skill-discovery-target', () => ({
  clearSkillDiscoveryCaches: clearCaches
}))
vi.mock('../../skills/bundled-skill-install/bundled-skill-local-host', () => ({
  localBundledSkillInput: async () => ({ agents: [] })
}))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/orca-state' })
}))

const plugin: ValidDiscoveredPlugin = {
  pluginKey: 'local.acme',
  rootDir: '/plugins/acme',
  manifest: pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'acme',
    publisher: 'local',
    name: 'Acme',
    version: '1.0.0',
    engines: { orca: '>=1.4.313' },
    pluginApi: 1,
    capabilities: [],
    contributes: { skills: [{ path: 'skills' }] }
  }),
  consentFingerprint: 'fingerprint',
  consentContentHash: 'reviewed',
  contentHash: 'reviewed',
  isDev: false
}

const service = {
  whenReady: async () => {},
  onChanged: () => () => {},
  getDiscovered: () => [plugin],
  isApprovedPlugin: () => true,
  activationState: () => 'approved' as const,
  options: { getPluginConsents: () => ({ 'local.acme': 'fingerprint' }) }
}

const readError = (code: string) =>
  Object.assign(new Error(`${code}: permission denied, open 'SKILL.md'`), { code })

describe('pluginSkillPlan', () => {
  it('keeps a plugin whose folder could not be read this time, and asks for a retry', async () => {
    verify.mockRejectedValueOnce(readError('EACCES'))
    const plan = await pluginSkillPlan(service, () => {})
    expect(plan).toEqual({ skills: [], kept: new Set(['local.acme']), readFailed: true })
  })

  it('drops a plugin whose content check failed, even when a path in it looks like a code', async () => {
    verify.mockRejectedValueOnce(
      new Error(
        'declarative content is unreadable: symlink not allowed in plugin content: skills/EIO'
      )
    )
    const plan = await pluginSkillPlan(service, () => {})
    expect(plan).toEqual({ skills: [], kept: new Set(), readFailed: false })
  })

  it('drops a plugin whose content changed since it was reviewed', async () => {
    verify.mockRejectedValueOnce(new Error('declarative content changed since it was reviewed'))
    const plan = await pluginSkillPlan(service, () => {})
    expect(plan).toEqual({ skills: [], kept: new Set(), readFailed: false })
  })
})

describe('isTransientReadError', () => {
  it('reads the code of the error or of a cause it wraps, never the message', () => {
    expect(isTransientReadError(readError('EBUSY'))).toBe(true)
    expect(
      isTransientReadError(new Error('skill skills: unreadable', { cause: readError('EACCES') }))
    ).toBe(true)
    expect(isTransientReadError(new Error('unreadable', { cause: { code: 'EIO' } }))).toBe(true)
    expect(
      isTransientReadError(new Error('symlink not allowed in plugin content: skills/EIO'))
    ).toBe(false)
    expect(isTransientReadError(readError('ENOENT'))).toBe(false)
    expect(
      isTransientReadError(
        Object.assign(new Error("ENOENT: open 'skills/EIO'"), { code: 'ENOENT' })
      )
    ).toBe(false)
  })
})

describe('installPluginSkillSync', () => {
  it('clears the discovery caches when a pass that may have removed a skill is aborted', async () => {
    let changed: (event: PluginChangeEvent) => void = () => {}
    const syncing = {
      ...service,
      getDiscovered: () => [],
      onChanged: (listener: (event: PluginChangeEvent) => void) => {
        changed = listener
        return () => {}
      }
    }
    let rerun: () => void = () => {}
    const rerunDone = new Promise<void>((resolve) => (rerun = resolve))
    // The first pass removes a skill, then a new change aborts it before it returns.
    place.mockImplementationOnce(
      (_skills, context) =>
        new Promise((_resolve, reject) => {
          context.signal?.addEventListener('abort', () => reject(context.signal?.reason))
          changed({ contentPacksChanged: true })
        })
    )
    // The rerun finds nothing left to change.
    place.mockImplementationOnce(async () => {
      rerun()
      return { placed: [], removed: [], conflicts: [], errors: [] }
    })
    const dispose = installPluginSkillSync(
      syncing,
      () => 'host',
      () => {}
    )
    changed({ contentPacksChanged: true })
    await rerunDone
    await vi.waitFor(() => expect(clearCaches).toHaveBeenCalledTimes(1))
    dispose()
  })
  it('clears the discovery caches when a pass returns errors and nothing placed or removed', async () => {
    clearCaches.mockClear()
    let changed: (event: PluginChangeEvent) => void = () => {}
    const syncing = {
      ...service,
      getDiscovered: () => [],
      onChanged: (listener: (event: PluginChangeEvent) => void) => {
        changed = listener
        return () => {}
      }
    }
    place.mockImplementationOnce(async () => ({
      placed: [],
      removed: [],
      conflicts: [],
      errors: ['could not remove a skill folder']
    }))
    const dispose = installPluginSkillSync(
      syncing,
      () => 'host',
      () => {}
    )
    changed({ contentPacksChanged: true })
    await vi.waitFor(() => expect(clearCaches).toHaveBeenCalled())
    dispose()
  })
})
