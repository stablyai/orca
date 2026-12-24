// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AgentLaunchSetupSelectFooter } from './AgentLaunchSetupFooter'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { SessionOptionDescriptor } from '../../../../shared/native-chat/input/native-chat-session-options'

afterEach(cleanup)

const ENTRY: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [{ agent: 'claude', kind: 'terminal' }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'terminal',
  terminal: {},
  structured: {},
  catalog: { origin: 'unknown' }
}
const DRAFT: AgentPickerDraft = {
  agent: 'claude',
  surface: 'terminal',
  choices: { model: 'sonnet' }
}
const EFFORT: SessionOptionDescriptor = {
  id: 'effort',
  label: 'Effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: ['low', 'medium', 'high'].map((value) => ({ value, label: value }))
  },
  valueSource: 'unknown',
  transport: 'agent-session',
  settable: true
}

// The footer action row, matched by its exact class list (option rows share some classes).
const ACTION_ROW = 'div[class="flex min-w-0 items-center gap-2"]'

function renderFooter(props: {
  installed: boolean
  effortSlot?: HTMLElement | null
  optionRows?: readonly SessionOptionDescriptor[]
  onDone?: () => void
}) {
  return render(
    <AgentLaunchSetupSelectFooter
      entry={ENTRY}
      draft={DRAFT}
      optionRows={props.optionRows ?? []}
      currentModel="sonnet"
      installed={props.installed}
      searching={false}
      effortSlot={props.effortSlot}
      onEdit={() => {}}
      onDone={props.onDone}
    />
  )
}

it('shows Done in the docked footer of an installed agent', () => {
  const slot = document.createElement('div')
  document.body.append(slot)
  renderFooter({ installed: true, effortSlot: slot, onDone: () => {} })
  expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  slot.remove()
})

it('hides Done in the docked footer of an entry with no installed surface', () => {
  const slot = document.createElement('div')
  document.body.append(slot)
  const { container } = renderFooter({ installed: false, effortSlot: slot, onDone: () => {} })
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
  expect(slot.querySelector('button')).toBeNull()
  expect(container.querySelector(ACTION_ROW)).toBeNull()
  slot.remove()
})

it('does not render an empty action row when the undocked footer has only option rows', () => {
  const { container } = renderFooter({ installed: true, optionRows: [EFFORT], onDone: () => {} })
  // The option bar still renders; the action row under it would only add spacing.
  expect(container.firstElementChild?.children.length).toBe(1)
  expect(container.querySelector(ACTION_ROW)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
})

it('keeps the action row when the undocked footer has children to show', () => {
  const { container } = render(
    <AgentLaunchSetupSelectFooter
      entry={ENTRY}
      draft={DRAFT}
      optionRows={[EFFORT]}
      currentModel="sonnet"
      installed
      searching={false}
      onEdit={() => {}}
    >
      <span>Open in</span>
    </AgentLaunchSetupSelectFooter>
  )
  expect(container.querySelector(ACTION_ROW)).not.toBeNull()
  expect(screen.getByText('Open in')).toBeTruthy()
})
