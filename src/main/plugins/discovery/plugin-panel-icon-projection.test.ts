import { expect, it } from 'vitest'
import { projectPluginPanelIcon } from './plugin-list-projection'
import { PluginStatusBarState } from '../status-bar/plugin-status-bar-state'

it('keeps names in icon and sends path icons, defaults applied, in iconPath', () => {
  expect(projectPluginPanelIcon(undefined)).toEqual({})
  expect(projectPluginPanelIcon('database')).toEqual({ icon: 'database' })
  expect(projectPluginPanelIcon({ path: 'M4 4h16v16H4z' })).toEqual({
    iconPath: { path: 'M4 4h16v16H4z', viewBox: '0 0 24 24', mode: 'stroke' }
  })
  expect(projectPluginPanelIcon({ path: 'M0 0h8', viewBox: '0 0 8 8', mode: 'fill' })).toEqual({
    iconPath: { path: 'M0 0h8', viewBox: '0 0 8 8', mode: 'fill' }
  })
  // Why: Chromium would draw nothing for these, so the panel keeps `puzzle`.
  expect(projectPluginPanelIcon({ path: 'M1. 2.L-.5-1.5' })).toEqual({})
  expect(projectPluginPanelIcon({ path: 'M0 0L1e39 1' })).toEqual({})
})

it('sends a status bar path icon from statusBar.update in iconPath, and lets each kind replace the other', () => {
  const state = new PluginStatusBarState()
  state.update('acme.radar', 'r1', 'prs', { icon: 'bell', text: '3 PRs' })
  state.update('acme.radar', 'r1', 'prs', { icon: { path: 'M4 4h16v16H4z', mode: 'fill' } })
  expect(state.snapshot()['acme.radar']?.prs).toEqual({
    text: '3 PRs',
    iconPath: { path: 'M4 4h16v16H4z', viewBox: '0 0 24 24', mode: 'fill' }
  })
  state.update('acme.radar', 'r1', 'prs', { icon: 'bell' })
  expect(state.snapshot()['acme.radar']?.prs).toEqual({ text: '3 PRs', icon: 'bell' })
})
