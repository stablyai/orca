import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureTerminalShutdownLayout,
  serializePanesInSeparateTasks
} from '../../snapshots/terminal-shutdown-layout-capture'
import { OrdinaryParkCaptureEpisodes, ordinaryParkCaptures } from './ordinary-park-capture-episodes'

vi.mock('@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler', () => ({
  flushTerminalOutput: () => {}
}))

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const REMOTE_PARK = {
  key: 'workspace',
  worktreeId: 'repo::/remote/worktree',
  tabIds: ['tab-1', 'tab-2'],
  repos: [{ id: 'repo', connectionId: 'ssh-1', executionHostId: null }]
}
const PARKED = new Set([REMOTE_PARK.key])

const terminals: Terminal[] = []
const stored = new Map<string, string>()

afterEach(() => {
  ordinaryParkCaptures.clear()
  stored.clear()
  for (const terminal of terminals.splice(0)) {
    terminal.dispose()
  }
})

function createTerminal(): Terminal {
  const terminal = new Terminal({ cols: 40, rows: 5, scrollback: 100, allowProposedApi: true })
  terminals.push(terminal)
  return terminal
}

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

/** Mounts a one-pane tab whose capture runs on a real terminal; `onSerialize` runs as its pane is serialized. */
function mountTab(tabId: string, onSerialize = (): void => {}): Terminal {
  const terminal = createTerminal()
  const addon = new SerializeAddon()
  terminal.loadAddon(addon)
  const serializeAddon = {
    serialize: (options?: { scrollback?: number }) => {
      onSerialize()
      return addon.serialize(options)
    }
  }
  const panes = [{ id: 1, leafId: LEAF_ID, terminal, serializeAddon }]
  ordinaryParkCaptures.set(tabId, async (signal) => {
    const serializedScrollback = await serializePanesInSeparateTasks(panes, signal)
    return () => {
      const layout = captureTerminalShutdownLayout({
        manager: { getPanes: () => panes },
        paneTransports: new Map(),
        existingLayout: {
          root: { type: 'leaf', leafId: LEAF_ID },
          activeLeafId: LEAF_ID,
          expandedLeafId: null
        },
        serializedScrollback
      })
      stored.set(tabId, layout.buffersByLeafId?.[LEAF_ID] ?? '')
    }
  })
  return terminal
}

async function restoredText(tabId: string): Promise<string> {
  const terminal = createTerminal()
  await write(terminal, stored.get(tabId) ?? '')
  const { active } = terminal.buffer
  return Array.from({ length: active.length }, (_, row) =>
    active.getLine(row)?.translateToString(true)
  )
    .join('\n')
    .trimEnd()
}

function startEpisodes(): { episodes: OrdinaryParkCaptureEpisodes; settled: Promise<void> } {
  let settle = (): void => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })
  return { episodes: new OrdinaryParkCaptureEpisodes(settle), settled }
}

// Guards against losing the only client copy of remote scrollback when a park unmounts panes.
describe('OrdinaryParkCaptureEpisodes', () => {
  it('restores output that arrived while later panes were serialized', async () => {
    let lateOutput = Promise.resolve()
    const first = mountTab('tab-1')
    const second = mountTab('tab-2', () => {
      lateOutput = write(first, '\r\nrow 9\r\nrow 10')
    })
    await write(first, Array.from({ length: 9 }, (_, row) => `row ${row}`).join('\r\n'))
    await write(second, 'other tab')
    const { episodes, settled } = startEpisodes()

    expect(episodes.advance(REMOTE_PARK)).toBe('pending')
    await settled
    await lateOutput
    expect(stored.size).toBe(0)
    expect(episodes.advance(REMOTE_PARK)).toBe('complete')

    expect(await restoredText('tab-1')).toBe(
      'row 0\nrow 1\nrow 2\nrow 3\nrow 4\nrow 5\nrow 6\nrow 7\nrow 8\nrow 9\nrow 10'
    )
    expect(await restoredText('tab-2')).toBe('other tab')
  })

  it('discards a capture interrupted by a reveal and captures again on the next park', async () => {
    const terminal = mountTab('tab-1')
    await write(terminal, 'before reveal')
    const { episodes, settled } = startEpisodes()
    const park = { ...REMOTE_PARK, tabIds: ['tab-1'] }

    episodes.advance(park)
    episodes.retain(new Set())
    await write(terminal, '\r\nafter reveal')
    episodes.retain(PARKED)
    expect(episodes.advance(park)).toBe('pending')
    await settled
    expect(episodes.advance(park)).toBe('complete')

    expect(await restoredText('tab-1')).toBe('before reveal\nafter reveal')
  })
})
