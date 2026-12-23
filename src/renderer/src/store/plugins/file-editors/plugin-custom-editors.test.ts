import { expect, it } from 'vitest'
import { customEditorsForFile, type ActivePluginCustomEditor } from './plugin-custom-editors'

function editor(
  pluginKey: string,
  match: Pick<ActivePluginCustomEditor, 'extensions' | 'filenames'>
): ActivePluginCustomEditor {
  return {
    id: 'editor',
    title: pluginKey,
    priority: 'default',
    key: `${pluginKey}/editor`,
    pluginKey,
    pluginName: pluginKey,
    ...match
  }
}

it('opens a file in the default editor whose match is most specific, as syntaxes rank', () => {
  const svg = editor('a.svg', { extensions: ['.svg'], filenames: [] })
  const drawio = editor('b.drawio', { extensions: ['.drawio.svg'], filenames: [] })
  const logo = editor('c.logo', { extensions: [], filenames: ['logo.drawio.svg'] })
  const editors = [svg, drawio, logo]

  expect(customEditorsForFile('/repo/arch.drawio.svg', editors)[0]?.key).toBe(drawio.key)
  expect(customEditorsForFile('/repo/logo.drawio.svg', editors)[0]?.key).toBe(logo.key)
  expect(customEditorsForFile('/repo/icon.svg', editors)[0]?.key).toBe(svg.key)
})
