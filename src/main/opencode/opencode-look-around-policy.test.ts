import { expect, it } from 'vitest'
import { withOpenCodeLookAroundEnv } from './opencode-look-around-policy'

it('preserves existing mixed-case inline config when adding Look around on Windows', () => {
  const model = 'example/model'
  const { env } = withOpenCodeLookAroundEnv(
    { env: { Opencode_Config_Content: JSON.stringify({ model }) }, envToDelete: [] },
    'look-around',
    { spec: { agent: 'opencode2' }, launchedVersion: '2.4.5' },
    {},
    'win32'
  )
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toMatchObject({
    model,
    default_agent: 'orca-look-around'
  })
  expect(env).not.toHaveProperty('Opencode_Config_Content')
})

it('keeps inherited inline settings unless the launch removes them', () => {
  const key = 'OPENCODE_CONFIG_CONTENT'
  const inherited = { [key]: JSON.stringify({ model: 'example/inherited' }) }
  const versioned = { spec: { agent: 'opencode2' }, launchedVersion: '2.4.5' }
  const keep = withOpenCodeLookAroundEnv(
    { env: {}, envToDelete: [] },
    'look-around',
    versioned,
    inherited
  )
  const remove = withOpenCodeLookAroundEnv(
    { env: {}, envToDelete: [key] },
    'look-around',
    versioned,
    inherited
  )
  expect(JSON.parse(keep.env[key])).toMatchObject({ model: 'example/inherited' })
  expect(JSON.parse(remove.env[key])).not.toHaveProperty('model')
})
