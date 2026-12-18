import { expect, it } from 'vitest'
import { projectPluginPanelPlacement } from './plugin-panel-placement-projection'

it('sends placement only for a tab panel, and scope only when it works on a workspace', () => {
  expect(projectPluginPanelPlacement({ placement: 'tab' })).toEqual({ placement: 'tab' })
  expect(projectPluginPanelPlacement({ placement: 'tab', scope: 'global' })).toEqual({
    placement: 'tab'
  })
  expect(projectPluginPanelPlacement({ placement: 'tab', scope: 'workspace' })).toEqual({
    placement: 'tab',
    scope: 'workspace'
  })
  // A sidebar panel's entry is what it was: its scope is ignored, with a warning.
  expect(projectPluginPanelPlacement({})).toEqual({})
  expect(projectPluginPanelPlacement({ placement: 'sidebar' })).toEqual({})
  expect(projectPluginPanelPlacement({ scope: 'workspace' })).toEqual({})
})
