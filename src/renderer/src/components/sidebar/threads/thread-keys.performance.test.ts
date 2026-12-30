import { expect, it } from 'vitest'
import { movedRecordLookup } from './thread-keys'
import type { SavedThread } from './thread-record'

function savedThread(pane: string, workspace = 'w'): SavedThread {
  const key = JSON.stringify(['local', workspace, 'terminal', 'codex', pane])
  return {
    key,
    host: 'local',
    workspace,
    agent: 'codex',
    title: '',
    at: 1,
    chat: null,
    provider: null,
    pane
  }
}

// Guards #91031: every pass over the open threads regrouped all saved history to look up one unsaved row.
it.each([100, 1000])('groups %i saved threads once across status updates', (count) => {
  let reads = 0
  const saved = new Map<string, SavedThread>()
  for (let i = 0; i < count; i++) {
    const row = savedThread(`tab-${i}:leaf`)
    saved.set(row.key, {
      ...row,
      get pane() {
        reads++
        return row.pane
      }
    })
  }
  const idle = savedThread('launch-idle')
  for (let update = 0; update < 5; update++) {
    const live = savedThread(`live-${update}:leaf`)
    expect(movedRecordLookup(saved, new Map([[live.key, live]]))(idle)).toBeUndefined()
  }
  expect(reads).toBe(count)
})
