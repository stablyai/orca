import { expect, it } from 'vitest'
import { projectPluginPanelPlacement } from './plugin-panel-placement-projection'

it('sends location only for a tab panel, and scope only when it works on a workspace', () => {
  expect(projectPluginPanelPlacement({ location: 'tab' })).toEqual({ location: 'tab' })
  expect(projectPluginPanelPlacement({ location: 'tab', scope: 'global' })).toEqual({
    location: 'tab'
  })
  expect(projectPluginPanelPlacement({ location: 'tab', scope: 'workspace' })).toEqual({
    location: 'tab',
    scope: 'workspace'
  })
  // A sidebar panel's entry is what it was: its scope is ignored, with a warning.
  expect(projectPluginPanelPlacement({})).toEqual({})
  expect(projectPluginPanelPlacement({ location: 'sidebar' })).toEqual({})
  expect(projectPluginPanelPlacement({ scope: 'workspace' })).toEqual({})
})
