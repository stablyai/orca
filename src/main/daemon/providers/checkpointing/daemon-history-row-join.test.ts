import { expect, it } from 'vitest'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import { DurableHistoryReplayEmulator } from '../../history/restoration/durable-history-replay-emulator'
import { findRepeatedRows, joinLiveOnReplay } from './daemon-history-row-join'

it('finds the rows both sides hold, up to a screen that changed since', () => {
  const old = ['a', 'b', 'c', 'd', 'e', '[##  ] 50%', '$ gi']
  expect(findRepeatedRows(old, ['c', 'd', 'e', '[##  ] 50%', '$ git status', 'x'], 5)).toEqual([
    2, 7
  ])
  expect(findRepeatedRows(old, ['c', 'd', 'e', '[####] 100%', '$ git status', 'x'], 5)).toEqual([
    2, 5
  ])
  expect(findRepeatedRows(old, ['c', 'd', 'other', '[##  ] 50%'], 5)).toBeNull()
})

it('keeps rows that only look repeated', () => {
  const run = ['$ make', 'cc a.c', 'cc b.c', 'done']
  expect(findRepeatedRows([...run, ...run], [...run, 'x'], 0)).toBeNull()
  expect(findRepeatedRows(['y', 'y', 'y', 'y'], ['y', 'y', 'y'], 0)).toBeNull()
  expect(findRepeatedRows(['a', '', '', ''], ['', '', '', 'b'], 0)).toBeNull()
})

it('does not add few or equal rows again that live still starts with', () => {
  expect(findRepeatedRows(['$ agent', ''], ['$ agent', '', ''], 0)).toEqual([0, 1])
  expect(findRepeatedRows(['ok', 'ok', 'ok'], ['ok', 'ok', 'ok', 'x'], 0)).toEqual([0, 3])
  expect(findRepeatedRows(['$ ls', 'a.txt'], ['$ ls', 'b.txt'], 0)).toBeNull()
})

it('keeps blank rows before the repeated ones, and links on their own row', async () => {
  const open = (text: string): DurableHistoryReplayEmulator => {
    const emulator = new DurableHistoryReplayEmulator({ cols: 20, rows: 10, scrollback: 100 })
    emulator.writeSync(text)
    return emulator
  }
  const old = open('z\r\n\r\n\r\nA\r\nB\r\nC\r\nX\x1b]8;;https://example.com\x1b\\')
  const live = open('A\r\nB\r\nC\r\nY')

  const joined = await joinLiveOnReplay(
    old,
    new ColdRestoreReplayWriter(old),
    live.getSnapshot(),
    null,
    { repeatsOldRows: true, onlyIfRepeated: false }
  )

  const restored = open(joined.snapshotAnsi)
  expect(restored.readNormalBufferRows().rows).toEqual(['z', '', '', 'X', 'A', 'B', 'C', 'Y'])
  expect(restored.getSnapshot().oscLinks ?? []).toEqual([])
  for (const emulator of [old, live, restored]) {
    emulator.dispose()
  }
})
