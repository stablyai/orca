import { describe, expect, it, vi } from 'vitest'

const zhHant: Record<string, string> = {
  'plugins.actionConfirmation.field.name': '名稱',
  'plugins.actionConfirmation.field.enabled': '啟用狀態',
  'plugins.actionConfirmation.fieldListSeparator': '、',
  'plugins.actionConfirmation.changeAutomationDetail': '外掛會變更：{{fields}}。'
}
let catalog: Record<string, string> = {}

vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (key: string, fallback: string, values?: Record<string, string>) =>
    (catalog[key] ?? fallback).replace(
      /\{\{(\w+)\}\}/g,
      (_slot, name: string) => values?.[name] ?? ''
    )
}))

const { pluginConfirmationCopy } = await import('./plugin-confirmation-copy')

const subject = {
  kind: 'automation.update' as const,
  automation: { id: 'a1', name: 'Nightly', project: 'orca', workspace: null, schedule: 'daily' },
  fields: ['name', 'enabled'] as const
}

describe('pluginConfirmationCopy field names', () => {
  it('keeps the English field list', () => {
    catalog = {}
    expect(pluginConfirmationCopy('Plug', subject).detail).toContain(
      'It would change: name, enabled.'
    )
  })

  it('translates each field name and the separator from the catalog', () => {
    catalog = zhHant
    expect(pluginConfirmationCopy('Plug', subject).detail).toContain('外掛會變更：名稱、啟用狀態。')
  })
})
