import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parse } from 'jsonc-parser'
import { claudeAgentViewChord } from './agent-view-keybindings'
import {
  installClaudeAgentView,
  refreshClaudeAgentView,
  removeClaudeAgentView
} from './agent-view-install'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('preserves JSONC comments and trailing commas through install and removal', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const path = join(root, 'keybindings.json')
  const original = `{
    // My keybindings
    "bindings": [{ "context": "Chat", "bindings": {
      // This user binding must survive
      "Alt+Control+G": "command:user-command",
    } }],
  }`
  writeFileSync(path, original)
  installClaudeAgentView(join(root, 'settings.json'))
  const installed = readFileSync(path, 'utf8')
  expect(installed).toContain('// My keybindings')
  expect(installed).toContain('// This user binding must survive')
  expect(claudeAgentViewChord(installed)).toBe('ctrl+alt+h')
  installClaudeAgentView(join(root, 'settings.json'))
  expect(readFileSync(path, 'utf8')).toBe(installed)
  removeClaudeAgentView(join(root, 'settings.json'))
  const removed = readFileSync(path, 'utf8')
  expect(removed).toContain('// This user binding must survive')
  expect(parse(removed).bindings[0].bindings['Alt+Control+G']).toBe('command:user-command')
  expect(claudeAgentViewChord(removed)).toBeUndefined()
})

it('never overwrites an unowned skill and removes only its own installation', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const folder = join(root, 'skills', 'orca-agent-view')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'user-owned')
  installClaudeAgentView(join(root, 'settings.json'))
  removeClaudeAgentView(join(root, 'settings.json'))
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('user-owned')
  rmSync(folder, { recursive: true })
  writeFileSync(
    join(root, 'keybindings.json'),
    JSON.stringify({ bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }] })
  )
  installClaudeAgentView(join(root, 'settings.json'))
  removeClaudeAgentView(join(root, 'settings.json'))
  expect(JSON.parse(readFileSync(join(root, 'keybindings.json'), 'utf8')).bindings).toEqual([
    { context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }
  ])
})

it('removes only its recorded binding across reinstalls, preserving other contexts and chords', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const settings = join(root, 'settings.json')
  const path = join(root, 'keybindings.json')
  installClaudeAgentView(settings)
  const config = JSON.parse(readFileSync(path, 'utf8'))
  const userBindings = [
    { context: 'Global', bindings: { 'ctrl+alt+g': 'command:orca-agent-view' } },
    { context: 'Chat', bindings: { 'ctrl+x': 'command:orca-agent-view' } }
  ]
  config.bindings.push(...userBindings)
  writeFileSync(path, JSON.stringify(config))
  installClaudeAgentView(settings)
  removeClaudeAgentView(settings)
  expect(JSON.parse(readFileSync(path, 'utf8')).bindings).toEqual([...userBindings])
})

it('retires Orca binding from minified and BOM-prefixed keybindings without corrupting user bindings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const settings = join(root, 'settings.json')
  const bindings = join(root, 'keybindings.json')
  const seedLegacy = (): void => {
    const legacy = join(root, 'skills', 'orca-agent-view')
    mkdirSync(join(legacy, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(legacy, '.claude-plugin', 'orca-managed.json'),
      JSON.stringify({
        owner: 'stablyai/orca/claude-agent-view',
        binding: { context: 'Chat', chord: 'ctrl+alt+g' }
      })
    )
  }

  // Minified user block followed by Orca's appended block (last array element).
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}},{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const minifiedRetired = readFileSync(bindings, 'utf8')
  expect(minifiedRetired).toBe(
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}}]}'
  )
  expect(JSON.parse(minifiedRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }]
  })

  // Same-chord reversed pair: Orca's block precedes a user block that binds the same chord.
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}},{"context":"Chat","bindings":{"ctrl+alt+g":"user:action"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const reversedRetired = readFileSync(bindings, 'utf8')
  expect(reversedRetired).toBe(
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"user:action"}}]}'
  )
  expect(JSON.parse(reversedRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+alt+g': 'user:action' } }]
  })

  // Shared block with a trailing comma and UTF-8 BOM + minified retirement.
  seedLegacy()
  const bom = String.fromCharCode(0xfeff)
  writeFileSync(
    bindings,
    `${bom}{"bindings":[{"context":"Chat","extra":true,"bindings":{"ctrl+alt+g":"command:orca-agent-view",}}]}`
  )
  await refreshClaudeAgentView(settings)
  const sharedRetired = readFileSync(bindings, 'utf8')
  expect(sharedRetired).toBe(`${bom}{"bindings":[{"context":"Chat","extra":true,"bindings":{}}]}`)
  expect(JSON.parse(sharedRetired.slice(1))).toEqual({
    bindings: [{ context: 'Chat', extra: true, bindings: {} }]
  })

  // Line comment ended by a bare CR before the separator after the first removed block.
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}} // keep\r,{"context":"Chat","bindings":{"ctrl+a":"user"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const bareCrRetired = readFileSync(bindings, 'utf8')
  expect(bareCrRetired).toBe(
    '{"bindings":[// keep\r{"context":"Chat","bindings":{"ctrl+a":"user"}}]}'
  )
  expect(parse(bareCrRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user' } }]
  })
})
