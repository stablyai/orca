import { expect, it } from 'vitest'
import type { ProjectConfig } from '../../../../../../shared/project/project-types'
import { saveProjectEnvChanges, type EnvChange } from './project-env-writes'

it('merges pending writes and only undoes values that still match the original write', async () => {
  let config: ProjectConfig = { envVars: { EXISTING: 'old' } }
  const save = (changes: EnvChange[]) =>
    saveProjectEnvChanges(
      'project',
      changes,
      () => ({ config }),
      async (_, updates) => {
        await Promise.resolve()
        config = updates.config!
        return true
      }
    )
  const [undo] = await Promise.all([
    save([
      { key: 'EXISTING', value: 'first' },
      { key: 'NEW', value: 'first' }
    ]),
    save([{ key: 'OTHER', value: 'second' }])
  ])
  expect(config.envVars).toEqual({ EXISTING: 'first', NEW: 'first', OTHER: 'second' })
  config = { ...config, instructionsPath: 'guide.md' }
  await save([{ key: 'NEW', value: 'edited' }])
  await save(undo!)
  expect(config).toEqual({
    envVars: { EXISTING: 'old', NEW: 'edited', OTHER: 'second' },
    instructionsPath: 'guide.md'
  })
})

it('does not return a successful undo record for a rejected save', async () => {
  const result = await saveProjectEnvChanges(
    'project',
    [{ key: 'PORT', value: '3000' }],
    () => ({ config: {} }),
    async () => false
  )
  expect(result).toBeNull()
})

it('still writes the displayed config to the host when a save changes nothing', async () => {
  const updates: unknown[] = []
  const result = await saveProjectEnvChanges(
    'project',
    [
      { key: 'PORT', value: '3000' },
      { key: 'ABSENT', value: undefined }
    ],
    () => ({ config: { envVars: { PORT: '3000' } } }),
    async (_, update) => {
      updates.push(update.config)
      return true
    }
  )
  expect(result).toEqual([])
  expect(updates).toEqual([{ envVars: { PORT: '3000' } }])
})
