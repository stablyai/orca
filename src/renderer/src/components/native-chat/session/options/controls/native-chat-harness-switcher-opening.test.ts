import { expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { withLastShownEntries } from './native-chat-harness-switcher-opening'

const codex = (read: AgentPickerEntry['catalogRead'], models: string[]): AgentPickerEntry => ({
  agent: 'codex',
  label: 'Codex',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models: models.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
  },
  catalogRead: read
})

it('stands the last models in only for an unread agent under the same catalog scope', () => {
  const last = { entries: [codex('settled', ['gpt-old'])], scope: 'host-1' }
  const unread = [codex('pending', [])]
  // While agents load the scope is unknown, so the last agents show with their models unread.
  const loading = withLastShownEntries(null, null, last)
  expect(
    loading.map((entry) => [
      entry.catalogRead,
      entry.catalog.origin,
      entry.structuredDefaultsPending
    ])
  ).toEqual([['pending', 'unknown', true]])
  expect(withLastShownEntries(unread, 'host-1', last)[0].catalog).toBe(last.entries[0].catalog)
  expect(withLastShownEntries(unread, 'host-1-repaired', last)).toBe(unread)
  expect(withLastShownEntries([], 'host-1', last)).toEqual([])
})
