import { describe, expect, it } from 'vitest'
import type {
  ComputerLivePreviewState,
  ComputerLivePreviewTarget
} from '../../../../../shared/computer/computer-live-preview-types'
import {
  INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW,
  nextComputerUseLivePreviewView,
  type ComputerUseLivePreviewView
} from './computer-use-live-preview-view'

function target(revision: number, appName = 'TextEdit'): ComputerLivePreviewTarget {
  return { revision, appName, windowId: revision, windowTitle: 'Untitled', ageMs: 0 }
}

function withFrame(revision: number): ComputerLivePreviewState {
  return {
    state: 'live',
    target: target(revision),
    frame: { data: `r${revision}`, format: 'jpeg', width: 4, height: 3 }
  }
}

function fold(answers: (ComputerLivePreviewState | null)[]): ComputerUseLivePreviewView {
  return answers.reduce(nextComputerUseLivePreviewView, INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW)
}

describe('nextComputerUseLivePreviewView', () => {
  it('shows only frames of the current target', () => {
    const live = fold([withFrame(1)])
    expect(live).toMatchObject({
      status: 'live',
      frame: { revision: 1, src: 'data:image/jpeg;base64,r1' }
    })

    // A frameless answer for the same window keeps its last frame; for a new window it drops it.
    expect(fold([withFrame(1), { state: 'live', target: target(1) }]).frame?.revision).toBe(1)
    expect(fold([withFrame(1), { state: 'live', target: target(2, 'Notes') }])).toMatchObject({
      status: 'switching',
      frame: null,
      target: { appName: 'Notes' }
    })
  })

  it('clears the frame whenever the host cannot show the window', () => {
    for (const answer of [
      { state: 'unavailable', target: target(1), reason: 'window_closed' },
      { state: 'unavailable', target: target(1), reason: 'permission_denied' },
      { state: 'idle' },
      null
    ] satisfies (ComputerLivePreviewState | null)[]) {
      expect(fold([withFrame(1), answer]).frame).toBeNull()
    }
  })
})
