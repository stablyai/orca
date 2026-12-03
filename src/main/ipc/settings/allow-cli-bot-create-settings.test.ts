// Who may create bots without a card is the owner's own switch: no agent, CLI or paired client may set
// it over `settings.update`, and the desktop window may only save a boolean.
import { describe, expect, it } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { SettingsUpdate } from '../../../shared/rpc-contract/client-ui/client-settings-params'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'

describe('allowCliBotCreate is the owner’s switch alone', () => {
  it('is refused by the RPC settings schema, so a CLI or paired client cannot grant it', () => {
    expect(SettingsUpdate.safeParse({ allowCliBotCreate: true }).success).toBe(false)
  })

  it('is kept from the desktop window only when it is a boolean', () => {
    expect(sanitizeRendererSettingsUpdate({ allowCliBotCreate: true })).toEqual({
      allowCliBotCreate: true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: renderer IPC args are untyped at runtime; this is what such a message would carry.
    const untyped = { allowCliBotCreate: 'yes' } as unknown as Partial<GlobalSettings>
    expect(sanitizeRendererSettingsUpdate(untyped)).toEqual({})
  })
})
