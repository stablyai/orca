import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  parseDevinHooksConfigText,
  readDevinHooksConfig,
  readDevinHooksSource,
  serializeDevinHooksConfig
} from './hook-config-json'

const BOM = '﻿'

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

it('reads a config.json a crash left holding only NUL bytes as absent', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'devin-config-')), 'config.json')
  try {
    writeFileSync(path, Buffer.alloc(1_866))
    expect(readDevinHooksConfig(path)).toEqual({})
    expect(readDevinHooksSource(path)).toEqual({ text: null, config: {} })
    // Real content Orca cannot parse stays refused.
    writeFileSync(path, '{ "hooks": [')
    expect(readDevinHooksConfig(path)).toBeNull()
    expect(readDevinHooksSource(path)).toBeNull()
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true })
  }
})
