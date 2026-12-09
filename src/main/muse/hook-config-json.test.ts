import { expect, it } from 'vitest'
import { parseMuseSettingsText, serializeMuseSettings } from './hook-config-json'

const BOM = String.fromCharCode(0xfeff)
const HOOKS_PATH = '/home/u/.orca/agent-hooks/muse-managed-hooks.json'

it('reads and edits a Muse settings.json saved with a UTF-8 BOM', () => {
  const saved = `${BOM}{
  "schema_version": 1,
  // Mine, not Orca's.
  "theme": "dark"
}
`

  expect(parseMuseSettingsText(saved, 'Muse settings.json')).toEqual({
    schema_version: 1,
    theme: 'dark'
  })

  const edited = serializeMuseSettings(saved, HOOKS_PATH)
  expect(edited.startsWith(`${BOM}{\n  "schema_version": 1,\n  // Mine, not Orca's.\n`)).toBe(true)
  const config = parseMuseSettingsText(edited, 'Muse settings.json')
  expect(config).toMatchObject({
    schema_version: 1,
    theme: 'dark',
    managed_hooks_path: HOOKS_PATH
  })
  expect(config?.managed_hooks_env_vars).toContain('ORCA_PANE_KEY')
})
