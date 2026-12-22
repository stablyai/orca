import { expect, it } from 'vitest'
import { createActivityInboxSelection } from './activity-inbox-selection'

it('does not revive a range anchor after its row leaves and re-enters the pickable list', () => {
  const selection = createActivityInboxSelection()
  const keys = ['agent:a', 'agent:b', 'agent:c']

  selection.setPickable(keys)
  selection.toggle('agent:a', false)
  selection.setPickable(['agent:b', 'agent:c'])
  expect([...selection.keys()]).toEqual([])

  selection.setPickable(keys)
  selection.toggle('agent:c', true)
  expect([...selection.keys()]).toEqual(['agent:c'])
})
