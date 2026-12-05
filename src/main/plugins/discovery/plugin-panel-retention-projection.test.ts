import { expect, it } from 'vitest'
import { projectPluginPanelRetention } from './plugin-panel-icon-projection'

it('marks a panel to keep only for an html panel with whenHidden "keep"', () => {
  expect(projectPluginPanelRetention({})).toEqual({})
  expect(projectPluginPanelRetention({ whenHidden: 'close' })).toEqual({})
  expect(projectPluginPanelRetention({ whenHidden: 'keep' })).toEqual({ retainWhenHidden: true })
  expect(projectPluginPanelRetention({ whenHidden: 'keep', ui: 'html' })).toEqual({
    retainWhenHidden: true
  })
  // A components panel accepts the field (with a warning) and keeps nothing.
  expect(projectPluginPanelRetention({ whenHidden: 'keep', ui: 'components' })).toEqual({})
})
