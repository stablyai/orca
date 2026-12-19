import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { projectPluginSkills } from './plugin-skill-projection'

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'acme',
  publisher: 'local',
  name: 'Acme',
  version: '1.0.0',
  engines: { orca: '>=1.4.313' },
  pluginApi: 1,
  capabilities: [],
  contributes: { skills: [{ path: 'skills', providers: ['claude'] }] }
})

it('lists the skill names discovery read', () => {
  expect(
    projectPluginSkills({ manifest, skills: [{ name: 'review', providers: ['claude'] }] })
  ).toEqual([{ name: 'review', detail: 'claude' }])
})

it('lists the declared skill folders when their names could not be read', () => {
  expect(projectPluginSkills({ manifest })).toEqual([{ name: 'skills', detail: 'claude' }])
})
