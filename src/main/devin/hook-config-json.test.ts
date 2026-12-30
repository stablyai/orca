import { expect, it } from 'vitest'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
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
  const userHooks: NonNullable<HooksConfig['hooks']> = {
    SessionStart: [{ hooks: [{ type: 'command', command: 'echo user' }] }]
  }
  const nextHooks: NonNullable<HooksConfig['hooks']> = {
    ...userHooks,
    Stop: [{ hooks: [{ type: 'command', command: 'orca' }] }]
  }

  expect(parseDevinHooksConfigText(saved, 'Devin config.json')).toEqual({ hooks: userHooks })

  const edited = serializeDevinHooksConfig(saved, { hooks: nextHooks })
  expect(edited.startsWith(`${BOM}{\n  "hooks": {\n    // keep the user hook\n`)).toBe(true)
  expect(parseDevinHooksConfigText(edited, 'Devin config.json')).toEqual({ hooks: nextHooks })
})

it('removes a sole hook property that ends with a trailing comma without leaving a stray comma', () => {
  const saved = `${BOM}{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"orca"}]}],}}`
  const removed = serializeDevinHooksConfig(saved, { hooks: {} })
  expect(removed).toBe(`${BOM}{"hooks":{}}`)
  expect(parseDevinHooksConfigText(removed, 'Devin config.json')).toEqual({ hooks: {} })
})

it('replaces an empty hooks value but never one the user wrote', () => {
  const next: HooksConfig = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'orca' }] }] } }

  for (const empty of ['[]', 'null']) {
    const text = serializeDevinHooksConfig(`{\n  // mine\n  "hooks": ${empty}\n}\n`, next)
    expect(text).toContain('// mine')
    expect(parseDevinHooksConfigText(text, 'test')).toEqual(next)
  }
  for (const mine of ['[{"command": "mine"}]', '[\n// {"command": "mine"}\n]', '"mine"']) {
    expect(() => serializeDevinHooksConfig(`{"hooks": ${mine}}`, next)).toThrow(
      '"hooks" must be an object'
    )
  }
})

it('keeps comments between the user hooks when Orca adds and removes its own', () => {
  const mine = { hooks: [{ type: 'command' as const, command: 'mine' }] }
  const orca = (command: string) => ({ hooks: [{ type: 'command' as const, command }] })
  const saved = `{"hooks": {"Stop": [
    // saved
    ${JSON.stringify(mine)}
  ]}}`
  const steps = [[mine, orca('old')], [mine, orca('new')], [mine]]

  let text = saved
  for (const Stop of steps) {
    text = serializeDevinHooksConfig(text, { hooks: { Stop } })
    expect(text).toContain('// saved')
    expect(parseDevinHooksConfigText(text, 'test')).toEqual({ hooks: { Stop } })
  }
})
