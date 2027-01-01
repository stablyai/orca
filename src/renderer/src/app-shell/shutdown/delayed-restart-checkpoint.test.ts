import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renewRendererRestartCheckpoint } from '#shared/app-lifecycle/shutdown/renderer-restart-preparation'
import { ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT } from '#shared/editor/saving/editor-save-events'
import {
  createShutdownCheckpointBeforeUnloadHandler,
  createShutdownCheckpointGuard
} from './shutdown-checkpoint-guard'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function preparedWindow(saveAgain: () => void) {
  const target = new EventTarget()
  let typed = 'at the click'
  let saved = ''
  let isFirstSave = true
  const guard = createShutdownCheckpointGuard(() => {
    if (!isFirstSave) {
      saveAgain()
    }
    isFirstSave = false
    saved = typed
  })
  target.addEventListener('beforeunload', createShutdownCheckpointBeforeUnloadHandler(guard))
  target.addEventListener(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT, guard.renew)
  const unload = () => target.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  unload()
  typed = 'while waiting'
  return { target, unload, saved: () => saved }
}

it('saves what was typed while the restart waited', async () => {
  const window = preparedWindow(() => {})
  await renewRendererRestartCheckpoint(window.target, async () => {})
  expect(window.saved()).toBe('while waiting')
})

it('still lets the window close when the second save fails or hangs', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const window = preparedWindow(() => {
    throw new Error('the writer is gone')
  })
  window.target.addEventListener(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, (event) => {
    if (event instanceof CustomEvent) {
      event.detail.claim()
    }
  })
  const renewed = vi.fn()
  void renewRendererRestartCheckpoint(window.target, () => new Promise(() => {})).then(renewed)

  await vi.advanceTimersByTimeAsync(10_000)
  expect(renewed).toHaveBeenCalledTimes(1)
  expect(window.unload()).toBe(true)
  expect(window.saved()).toBe('at the click')
})
