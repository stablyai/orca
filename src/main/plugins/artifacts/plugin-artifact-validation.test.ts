import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type * as SkillFolderModule from './plugin-skill-folder'
import { validateDiscoveredPluginFiles } from './plugin-artifact-validation'

const resolveSkills = vi.hoisted(() => vi.fn<() => Promise<never>>())

vi.mock('./plugin-skill-folder', async (importOriginal) => ({
  ...(await importOriginal<typeof SkillFolderModule>()),
  resolvePluginSkills: resolveSkills
}))

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'acme',
  publisher: 'local',
  name: 'Acme',
  version: '1.0.0',
  engines: { orca: '>=1.4.313' },
  pluginApi: 1,
  capabilities: [],
  contributes: { skills: [{ path: 'skills' }] }
})

describe('validateDiscoveredPluginFiles', () => {
  it('keeps a plugin valid when its skill folder cannot be read for a moment', async () => {
    const unreadable = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    resolveSkills.mockRejectedValueOnce(new Error('skill skills: denied', { cause: unreadable }))
    await expect(validateDiscoveredPluginFiles('/plugins/acme', manifest, false)).resolves.toEqual({
      ok: true
    })
  })

  it('fails a plugin whose skill folder breaks the skill rules', async () => {
    resolveSkills.mockRejectedValueOnce(new Error('skill skills: SKILL.md needs a name'))
    await expect(validateDiscoveredPluginFiles('/plugins/acme', manifest, false)).resolves.toEqual({
      ok: false,
      error: 'skill skills: SKILL.md needs a name'
    })
  })
})
