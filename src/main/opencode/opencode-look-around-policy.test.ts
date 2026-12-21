import { expect, it } from 'vitest'
import { withOpenCodeLookAroundEnvironment } from './opencode-look-around-policy'

it('preserves existing mixed-case inline config when adding Look around on Windows', () => {
  const model = 'example/model'
  const { env } = withOpenCodeLookAroundEnvironment(
    { env: { Opencode_Config_Content: JSON.stringify({ model }) }, envToDelete: [] },
    'look-around',
    { spec: { agent: 'opencode2' }, launchedVersion: '2.4.5' },
    'win32'
  )
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toMatchObject({
    model,
    default_agent: 'orca-look-around'
  })
  expect(env).not.toHaveProperty('Opencode_Config_Content')
})
