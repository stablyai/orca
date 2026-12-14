import { describe, expect, it } from 'vitest'
import { orcadServeProcessSpec } from './serve-orcad-launch'

const nodeSelection = {
  kind: 'orcad',
  runtime: '/runtimes/node-abc/bin/node',
  entry: '/slots/1.0.0/orcad-server.js',
  version: '1.0.0+abc'
} as const

const standaloneSelection = {
  kind: 'orcad',
  runtime: '/slots/1.0.0/orcad',
  entry: '',
  version: '1.0.0+abc'
} as const

describe('orcadServeProcessSpec', () => {
  it('runs a Node selection’s entry from its slot directory', () => {
    const spec = orcadServeProcessSpec(nodeSelection, {}, '/profile', {})
    expect(spec.program).toBe(nodeSelection.runtime)
    expect(spec.args?.[0]).toBe(nodeSelection.entry)
    expect(spec.cwd).toBe('/slots/1.0.0')
  })

  // #54917: the standalone tarball's launcher exports BUN_BE_BUN=1 for the CLI; passing the empty
  // entry or that variable through would run the compiled orcad as a plain Bun interpreter of ''.
  it('spawns a standalone selection without an entry argument or BUN_BE_BUN', () => {
    const spec = orcadServeProcessSpec(standaloneSelection, { port: '0' }, '/profile', {
      BUN_BE_BUN: '1'
    })
    expect(spec.program).toBe(standaloneSelection.runtime)
    expect(spec.args).not.toContain('')
    expect(spec.args).toContain('--port')
    expect(spec.cwd).toBe('/slots/1.0.0')
    expect(spec.env).not.toHaveProperty('BUN_BE_BUN')
  })

  it('stashes stripped BUN_OPTIONS into ORCA_NODE_CA_OPTIONS while preserving any existing stash', () => {
    const spec = orcadServeProcessSpec(standaloneSelection, {}, '/profile', {
      ORCA_NODE_CA_OPTIONS: '--use-openssl-ca',
      BUN_OPTIONS: '--use-bundled-ca'
    })
    expect(spec.env).not.toHaveProperty('BUN_OPTIONS')
    expect(spec.env?.ORCA_NODE_CA_OPTIONS).toBe('--use-openssl-ca --use-bundled-ca')
  })
})
