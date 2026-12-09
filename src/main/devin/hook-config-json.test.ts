import { expect, it } from 'vitest'
import { parseDevinHooksConfigText, serializeDevinHooksConfig } from './hook-config-json'

const BOM = '\uFEFF'

it('reads and edits a Devin config.json saved with a UTF-8 BOM', () => {
  const saved = `${BOM}{
  "hooks": {
    // keep the user hook
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "echo user" }] }]
  }
}
`
  const userHooks = { SessionStart: [{ hooks: [{ type: 'command', command: 'echo user' }] }] }
  const nextHooks = { ...userHooks, Stop: [{ hooks: [{ type: 'command', command: 'orca' }] }] }

  expect(parseDevinHooksConfigText(saved, 'Devin config.json')).toEqual({ hooks: userHooks })

  const edited = serializeDevinHooksConfig(saved, { hooks: nextHooks })
  expect(edited.startsWith(`${BOM}{\n  "hooks": {\n    // keep the user hook\n`)).toBe(true)
  expect(parseDevinHooksConfigText(edited, 'Devin config.json')).toEqual({ hooks: nextHooks })
})
