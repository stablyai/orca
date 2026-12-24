import '../xterm-env-polyfill'
import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../headless-emulator'
import { daemonReattachSnapshotFields } from '../../providers/adapter/daemon-spawn-result-identity'

it('reports a standing DECSET 2031 subscription in the reattach result, and none once withdrawn', () => {
  const emulator = new HeadlessEmulator({ cols: 20, rows: 5 })
  try {
    emulator.writeSync('\x1b[?2031h$ ')
    // A restarted main re-seeds its viewers from this; the subscriber stays owed theme reports.
    expect(
      daemonReattachSnapshotFields(emulator.getSnapshot(), undefined).snapshotMode2031Subscribed
    ).toBe(true)

    emulator.writeSync('\x1b[?2031l')
    expect(
      daemonReattachSnapshotFields(emulator.getSnapshot(), undefined).snapshotMode2031Subscribed
    ).toBeUndefined()
  } finally {
    emulator.dispose()
  }
})
