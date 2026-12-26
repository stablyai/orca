import { expect, it } from 'vitest'
import { hasCurrentPolytokenHooks, updatePolytokenHooks } from './polytoken-hooks-json'

it('repairs only owned hooks, preserving third-party entries and refusing damaged arrays', () => {
  const script = '/home/test user/.orca/agent-hooks/polytoken-hook.sh'
  const user = { name: 'orca-managed-custom', event: 'stop', handler: { bash: 'echo ok' } }
  const original = JSON.stringify([user])
  const installed = updatePolytokenHooks(original, 'install', script)
  expect(installed.state).toBe('installed')
  const merged = JSON.stringify(JSON.parse(installed.text).toReversed())
  expect(hasCurrentPolytokenHooks(merged, script)).toBe(true)
  expect(hasCurrentPolytokenHooks(merged, '/another/home/polytoken-hook.sh')).toBe(false)
  expect(updatePolytokenHooks(installed.text, 'install', script)).toEqual(installed)
  const partial = installed.text.replace('orca-managed-polytoken-stop', 'third-party')
  expect(hasCurrentPolytokenHooks(partial, script)).toBe(false)
  expect(updatePolytokenHooks(partial, 'status', script).state).toBe('partial')
  expect(JSON.parse(updatePolytokenHooks(installed.text, 'remove', script).text)).toEqual([user])
  for (const raw of ['{', '{}', '[null]', '["!stop"]']) {
    expect(() => updatePolytokenHooks(raw, 'install', script)).toThrow()
  }
})
