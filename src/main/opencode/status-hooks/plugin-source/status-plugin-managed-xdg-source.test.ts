import { describe, expect, it } from 'vitest'
import { getOpenCodePluginSource } from './status-plugin-module-source'
import { getStatusPluginManagedXdgSource } from './status-plugin-managed-xdg-source'

describe('managed OpenCode shell XDG plugin source', () => {
  it('embeds restore + shell.create.before registration helpers', () => {
    const source = getStatusPluginManagedXdgSource().join('\n')
    expect(source).toContain('function restoreManagedDataAccountHostXdgInEnv')
    expect(source).toContain('function applyManagedDataAccountHostXdgShellEnvOverlay')
    expect(source).toContain('shell.hook("create.before"')
    expect(source).toContain('ORCA_DATA_ACCOUNT_ORIGINAL_ENV')
  })

  it('wires shell.env and setup registration into the generated plugin', () => {
    const plugin = getOpenCodePluginSource()
    expect(plugin).toContain('"shell.env"')
    expect(plugin).toContain('applyManagedDataAccountHostXdgShellEnvOverlay(output.env)')
    expect(plugin).toContain('registerManagedDataAccountShellXdgHook')
    expect(plugin).toContain('restoreManagedDataAccountHostXdgInEnv')
  })
})
