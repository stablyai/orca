import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readPluginDeclaredSettings, writePluginDeclaredSetting } from './plugin-declared-settings'
import { expandPluginSetting } from './plugin-setting-options'

it('keeps a retired override resettable without allowing offline writes to its scope', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-settings-'))
  try {
    const bank = { key: 'bank', title: 'Bank', type: 'string', dynamicOptions: true } as const
    const offline = { userDataPath, fields: [bank], findValidPlugin: () => null, dataChanged() {} }
    const live = {
      ...offline,
      fields: expandPluginSetting(bank, {
        choices: [{ value: 'notes', label: 'Notes' }],
        scopes: [{ id: 'nova', label: 'Nova' }]
      })
    }
    const plugin = 'acme.notes'
    expect(writePluginDeclaredSetting(live, plugin, 'bank/nova', 'notes').ok).toBe(true)
    expect(readPluginDeclaredSettings(offline, plugin)?.values).toEqual({ 'bank/nova': 'notes' })
    expect(writePluginDeclaredSetting(offline, plugin, 'bank/nova', 'other').ok).toBe(false)
    expect(writePluginDeclaredSetting(offline, plugin, 'bank/unknown', null).ok).toBe(false)
    expect(writePluginDeclaredSetting(offline, plugin, 'bank/nova', null).ok).toBe(true)
    expect(readPluginDeclaredSettings(live, plugin)?.values).toEqual({})
  } finally {
    await rm(userDataPath, { recursive: true, force: true })
  }
})

it('keeps password inputs out of ordinary settings, including values left by older versions', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-settings-'))
  try {
    const plugin = 'acme.notes'
    const field = { key: 'token', title: 'API key', type: 'string' } as const
    const ordinary = {
      userDataPath,
      fields: [field],
      findValidPlugin: () => null,
      dataChanged() {}
    }
    const protectedField = { ...ordinary, fields: [{ ...field, secret: true }] }
    expect(writePluginDeclaredSetting(ordinary, plugin, 'token', 'old-value').ok).toBe(true)
    expect(readPluginDeclaredSettings(protectedField, plugin)?.values).toEqual({})
    expect(writePluginDeclaredSetting(protectedField, plugin, 'token', 'new-value').ok).toBe(false)
    expect(readPluginDeclaredSettings(ordinary, plugin)?.values).toEqual({ token: 'old-value' })
  } finally {
    await rm(userDataPath, { recursive: true, force: true })
  }
})
