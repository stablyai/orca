import { afterEach, expect, it, vi } from 'vitest'
import {
  bufferPtyShutdownReplayData,
  ptyDataHandlers,
  ptyReplayHandlers,
  unregisterPtyDataHandlers
} from './pty-shutdown-data-suspension'

const PTY = 'pty-shutdown-replay'

afterEach(() => {
  ptyDataHandlers.delete(PTY)
  ptyReplayHandlers.delete(PTY)
})

it('replays an image buffered during a shutdown that rolls back with the metadata it arrived with', () => {
  const replay = vi.fn()
  ptyDataHandlers.set(PTY, () => {})
  ptyReplayHandlers.set(PTY, replay)
  const [shutdown] = unregisterPtyDataHandlers([PTY])

  // A recovery image can be the only record of a withdrawal whose bytes were dropped.
  const options = { replayingBufferedData: true, mode2031Subscribed: false }
  expect(bufferPtyShutdownReplayData(PTY, 'image', options)).toBe(true)
  shutdown.rollback()

  expect(replay).toHaveBeenCalledWith('image', options)
})
