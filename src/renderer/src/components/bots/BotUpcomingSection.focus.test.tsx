// @vitest-environment happy-dom
import { act, createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BotUpcomingSection } from './BotUpcomingSection'
import { botAutomationCardRows } from './bot-automation-card'
import { NO_ACTIVITY, type BotActivityWithAuthority } from './use-bot-activity'
import type {
  BotAutomationDeleteOutcome,
  BotAutomationDeletion,
  BotAutomationPending
} from './use-bot-automation-delete'

const bot = makeTestBot({ id: 'b1', name: 'Scout', hostId: 'local' })
const generation = Symbol('visit')

function automation(
  id: string,
  name: string
): BotActivityWithAuthority['activity']['automations'][0] {
  return {
    key: id,
    failing: false,
    automation: {
      id,
      name,
      enabled: true,
      nextRunAt: 100,
      updatedAt: 1,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: null
    }
  }
}

function wait(id: string, name: string): BotActivityWithAuthority['activity']['waits'][0] {
  return automation(id, name)
}

/** The host's delete: one outcome per admission, settled when the test says. */
let settle: (outcome: BotAutomationDeleteOutcome) => void = () => {}

type Visit = {
  names: [string, string][]
  waits?: [string, string][]
  pending?: string[]
  offline?: boolean
}

function deletionFor(visit: Visit, activity: BotActivityWithAuthority): BotAutomationDeletion {
  const listed = new Set(visit.names.map(([id]) => id))
  return {
    authority: { kind: 'local' },
    botKey: 'local:b1',
    generation,
    hidden: new Set(),
    pending: new Map<string, BotAutomationPending>(
      (visit.pending ?? []).map((id) => [id, { opId: 1, admittedAsTrouble: false }])
    ),
    offline: visit.offline ?? false,
    currentReadFor: () => activity,
    membership: (intent) => (listed.has(intent.id) ? 'listed' : 'absent'),
    ownsFocus: () => true,
    canAdmit: () => true,
    admit: () => ({
      opId: 1,
      settled: new Promise<BotAutomationDeleteOutcome>((resolve) => {
        settle = resolve
      })
    })
  }
}

const panelFallback = createRef<HTMLDivElement>()

function Panel(visit: Visit): React.JSX.Element {
  const activity: BotActivityWithAuthority = {
    authority: { kind: 'local' },
    activity: {
      ...NO_ACTIVITY,
      automations: visit.names.map(([id, name]) => automation(id, name)),
      waits: (visit.waits ?? []).map(([id, name]) => wait(id, name))
    }
  }
  const rows = botAutomationCardRows(bot, activity.activity, 0).filter(
    (row) => row.kind === 'automation' || row.kind === 'wait'
  )
  return (
    <TooltipProvider>
      <div data-bot-home-panel="" ref={panelFallback} tabIndex={-1}>
        <button type="button" data-bot-panel-gear="">
          Settings
        </button>
        <fieldset disabled={visit.offline ?? false}>
          <BotUpcomingSection
            bot={bot}
            rows={rows}
            hiddenKeys={new Set()}
            upNext={undefined}
            hasAutomations
            hasConnectorNeed={false}
            now={0}
            deletion={deletionFor(visit, activity)}
            panelFallback={panelFallback}
          />
        </fieldset>
        <button type="button">Elsewhere</button>
        <div role="dialog" aria-label="Another dialog">
          <button type="button">In another dialog</button>
        </div>
      </div>
    </TooltipProvider>
  )
}

beforeEach(() => {
  useAppStore.setState({ settings: null })
})

afterEach(() => {
  cleanup()
})

const rowOf = (name: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[data-bot-panel-row]')].find(
    (row) => row.querySelector('button')?.textContent === name
  )!
const titleOf = (name: string): HTMLElement => rowOf(name).querySelector('button')!
const moreOf = (name: string): HTMLElement =>
  rowOf(name).querySelector('button[data-bot-row-more]')!
const settleTimers = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

async function askToDelete(name: string): Promise<void> {
  act(() => moreOf(name).focus())
  fireEvent.keyDown(moreOf(name), { key: 'Enter' })
  const item = await screen.findByRole('menuitem', { name: 'Delete' })
  fireEvent.click(item)
  await settleTimers()
}

const ABC: [string, string][] = [
  ['a', 'Alpha'],
  ['b', 'Beta'],
  ['c', 'Gamma']
]

it('returns focus from a cancelled confirm to the next row when the asking row is gone', async () => {
  const view = render(<Panel names={ABC} />)
  await askToDelete('Beta')
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await settleTimers()
  await settleTimers()
  expect(document.activeElement).toBe(titleOf('Gamma'))
})

it('returns focus from a cancelled confirm to the panel gear when the panel went offline', async () => {
  const view = render(<Panel names={ABC} />)
  await askToDelete('Beta')
  view.rerender(<Panel names={ABC} offline />)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await settleTimers()
  await settleTimers()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }))
})

it('returns focus from a cancelled confirm to the row that asked (control)', async () => {
  render(<Panel names={ABC} />)
  await askToDelete('Beta')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await settleTimers()
  await settleTimers()
  expect(document.activeElement).toBe(moreOf('Beta'))
})

it('leaves New hidden when newer focus moved elsewhere and blurred after the last row left', async () => {
  const view = render(<Panel names={[['a', 'Alpha']]} />)
  act(() => titleOf('Alpha').focus())
  view.rerender(<Panel names={[]} />)
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
  await act(async () => {
    // The user's focus lands, then leaves to the page, before anything else renders.
    await Promise.resolve()
    elsewhere.focus()
    elsewhere.blur()
  })
  expect(document.activeElement).toBe(document.body)
})

it('moves focus to New when the last row leaves and nothing else moved it (control)', async () => {
  const view = render(<Panel names={[['a', 'Alpha']]} />)
  act(() => titleOf('Alpha').focus())
  view.rerender(<Panel names={[]} />)
  await act(async () => {})
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New automation' }))
})

async function deleteWithoutConfirm(name: string): Promise<void> {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/fixture-home'), skipDeleteAutomationConfirm: true }
  })
  await askToDelete(name)
}

it('keeps a settled delete from taking focus back after the user moved on and it fell to the page', async () => {
  const view = render(<Panel names={ABC} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={ABC} pending={['b']} />)
  expect(document.activeElement).toBe(moreOf('Beta'))
  // The user moves on while the delete is out; that row's focus later falls to the page.
  act(() => {
    fireEvent.keyDown(document.body, { key: 'Tab' })
    titleOf('Gamma').focus()
  })
  act(() => titleOf('Gamma').blur())
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('keeps a settled delete from taking focus back after code moved focus elsewhere', async () => {
  const view = render(<Panel names={ABC} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={ABC} pending={['b']} />)
  // No key or press: another part of the app moved focus, then it fell to the page.
  act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus())
  act(() => screen.getByRole('button', { name: 'Elsewhere' }).blur())
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('keeps a settled delete from taking focus back after a direct blur of its still-listed row', async () => {
  const view = render(<Panel names={ABC} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={ABC} pending={['b']} />)
  // A screen reader or code blurs the row's control: focus goes straight to the page.
  act(() => moreOf('Beta').blur())
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('keeps a settled delete from taking focus back after an unrelated dialog had it', async () => {
  const view = render(<Panel names={ABC} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={ABC} pending={['b']} />)
  const other = screen.getByRole('button', { name: 'In another dialog' })
  act(() => other.focus())
  act(() => other.blur())
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it("returns a confirmed delete to its row's ⋯ as Cancel does, then to the next row when it goes", async () => {
  const view = render(<Panel names={ABC} />)
  await askToDelete('Beta')
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await settleTimers()
  view.rerender(<Panel names={ABC} pending={['b']} />)
  expect(document.activeElement).toBe(moreOf('Beta'))
  view.rerender(<Panel names={[ABC[0], ABC[2]]} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(titleOf('Gamma'))
})

it("hands a settled delete's focus to the next row when the user stayed on it (control)", async () => {
  const view = render(<Panel names={ABC} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={ABC} pending={['b']} />)
  // A shortcut that moves no focus is not the user leaving.
  fireEvent.keyDown(moreOf('Beta'), { key: 's', metaKey: true })
  view.rerender(<Panel names={[ABC[0], ABC[2]]} pending={['b']} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(titleOf('Gamma'))
})

it("hands a settled delete's focus to a wait below it, as to any row", async () => {
  const view = render(<Panel names={[ABC[0], ABC[1]]} waits={[['w', 'Wait for CI']]} />)
  await deleteWithoutConfirm('Beta')
  view.rerender(<Panel names={[ABC[0], ABC[1]]} waits={[['w', 'Wait for CI']]} pending={['b']} />)
  view.rerender(<Panel names={[ABC[0]]} waits={[['w', 'Wait for CI']]} pending={['b']} />)
  await act(async () => settle('hidden'))
  await act(async () => {})
  expect(document.activeElement).toBe(titleOf('Wait for CI'))
})
