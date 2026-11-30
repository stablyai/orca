import { defineFixture } from '../../../component-fixtures/component-fixture'
import CodexRestartChip from './CodexRestartChip'

// Invented accounts; the overlay sits over a pane-sized box as it does over a live terminal.
function notice(previousAccountLabel: string, nextAccountLabel: string) {
  return {
    codexRestartNoticeByPtyId: {
      'fixture-pty': {
        previousAccountLabel,
        nextAccountLabel
      }
    }
  }
}

function Pane(): React.JSX.Element {
  return (
    <div className="relative h-80 bg-background">
      <CodexRestartChip ptyId="fixture-pty" onReturnFocus={() => {}} />
    </div>
  )
}

export const accountSwitched = defineFixture({
  width: 960,
  store: notice('dana@example.com', 'robin@example.org'),
  render: () => <Pane />
})

export const accountSwitchedNarrow = defineFixture({
  width: 360,
  store: notice('dana@example.com', 'robin@example.org'),
  render: () => <Pane />
})

export const accountSwitchedLongLabels = defineFixture({
  width: 640,
  store: notice(
    'a.very.long.workspace.account.name@research-team.example.com',
    'another.long.account.label.for.billing@operations.example.org'
  ),
  render: () => <Pane />
})

export const accountSwitchedNarrowLongEmail = defineFixture({
  width: 360,
  store: notice('a.very.long.name@example-company.com', 'acct-b@example.com'),
  render: () => <Pane />
})

export const accountSwitchedNarrowLongDestination = defineFixture({
  width: 360,
  store: notice(
    'acct-a@example.com',
    'another.long.account.label.for.billing@operations.example.org'
  ),
  render: () => <Pane />
})
