import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { isTransientReadError, pluginSkillPlan } from './plugin-skill-sync'

const verify = vi.hoisted(() => vi.fn<() => Promise<void>>())

vi.mock('../artifacts/plugin-declarative-content-integrity', () => ({
  verifyDeclarativePluginContent: verify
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
    engines: { orca: '>=1.4.310' },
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
