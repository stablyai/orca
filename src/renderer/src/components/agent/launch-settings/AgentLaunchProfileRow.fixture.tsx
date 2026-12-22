import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentLaunchProfileRow } from './AgentLaunchProfileRow'

const profiles = ['local', 'work', 'sandbox']

export const selected = defineFixture({
  width: 320,
  render: () => <AgentLaunchProfileRow profiles={profiles} selected="work" onSelect={() => {}} />
})

export const open = defineFixture({
  width: 320,
  render: () => <AgentLaunchProfileRow profiles={profiles} selected="work" onSelect={() => {}} />,
  interact(frame) {
    // Radix triggers open on pointerdown, not click.
    frame
      .querySelector('button')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
})
