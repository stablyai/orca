// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  getFloatingWorkspacePanelAction,
  registerFloatingWorkspaceActivityRevealOwner,
  requestFloatingWorkspaceActivityReveal,
  suppressFloatingWorkspaceRevealFocus,
  supersedeFloatingWorkspaceActivityReveal
} from './floating-workspace-activity-reveal'

beforeEach(() => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), floatingTerminalEnabled: true },
    floatingWorkspacePanelOpen: false
  })
})

afterEach(() => {
  supersedeFloatingWorkspaceActivityReveal()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('does not open for a selection interrupted by an independent panel action', () => {
  const unregister = registerFloatingWorkspaceActivityRevealOwner(() =>
    useAppStore.getState().setFloatingWorkspacePanelOpen(true)
  )
  try {
    requestFloatingWorkspaceActivityReveal({
      tabId: 'target',
      signal: getFloatingWorkspacePanelAction(),
      select: () => {
        supersedeFloatingWorkspaceActivityReveal()
        return true
      },
      deliver: () => {},
      onError: (error) => {
        throw error
      }
    })
    expect(useAppStore.getState().floatingWorkspacePanelOpen).toBe(false)
  } finally {
    unregister()
  }
})

it('keeps default reveal focus suppressed when input interrupts a visible panel before delivery', () => {
  const attempt = new AbortController()
  let delivered = false
  const unregister = registerFloatingWorkspaceActivityRevealOwner(() => {
    useAppStore.getState().setFloatingWorkspacePanelOpen(true)
    attempt.abort()
  })
  try {
    requestFloatingWorkspaceActivityReveal({
      tabId: 'target',
      signal: attempt.signal,
      select: () => true,
      deliver: () => {
        delivered = true
      },
      onError: (error) => {
        throw error
      }
    })
    expect(useAppStore.getState().floatingWorkspacePanelOpen).toBe(true)
    expect(delivered).toBe(false)
    expect(suppressFloatingWorkspaceRevealFocus('target')).toBe(true)
    supersedeFloatingWorkspaceActivityReveal()
    expect(suppressFloatingWorkspaceRevealFocus('target')).toBe(false)
  } finally {
    unregister()
  }
})
