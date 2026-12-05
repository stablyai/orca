// @vitest-environment happy-dom
// An acknowledged Custom draft must not overwrite a newer saved schedule on close, and a schedule
// edit made while a zone choice is pending must survive close.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { patchLookAround, type BotLookAround } from '../../../../../shared/bots/bot-look-around'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import type * as LookAroundCopy from '@/components/bots/bot-look-around-copy'
import type { LookAroundStatus } from '@/components/bots/use-look-around-status'

const mocks = vi.hoisted(
  (): {
    status: LookAroundStatus | null
    probe: Mock<() => Promise<boolean>>
  } => ({
    status: null,
    probe: vi.fn(async () => true)
  })
)
vi.mock('@/components/bots/use-look-around-status', () => ({
  useLookAroundStatus: () => mocks.status,
  useLookAroundReadError: () => null,
  useLookAroundFailing: () => 0,
  lookAroundHostTakesCustom: mocks.probe,
  refreshLookAroundStatus: vi.fn()
}))
vi.mock('./BotLookAroundStatus', () => ({
  BotLookAroundStatus: ({ unsaved }: { unsaved: boolean }) => (
    <p>{unsaved ? 'Not saved' : 'Saved'}</p>
  )
}))
vi.mock('@/components/bots/bot-presentation', () => ({ botAgentLabel: () => 'Claude Code' }))
vi.mock('@/components/bots/use-bot-activity', () => ({ useBotActivity: () => ({}) }))
vi.mock('@/components/bots/use-bot-host-label', () => ({ useBotHostLabel: () => 'Server' }))
vi.mock('@/components/bots/bot-look-around-copy', async (original) => ({
  ...(await original<typeof LookAroundCopy>()),
  viewerTimeZone: () => 'America/Los_Angeles'
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({
    children,
    value,
    onValueChange
  }: {
    children: ReactNode
    value: string
    onValueChange: (value: string) => void
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectSeparator: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  )
}))

import { BotLookAroundSection } from './BotLookAroundSection'
import { lookAroundEditorBot as base } from './look-around-editor.test-fixture'

function deferred() {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Settings bound to a live saved bot: our saves and saves from elsewhere both reach the editor. */
function live(initial: BotLookAround) {
  let saved = initial
  let push: (next: BotLookAround) => void = () => {}
  const update = vi.fn(async ({ lookAround }: BotUpdateParams['updates']) => {
    saved = patchLookAround(saved, lookAround ?? {}, 0, 'UTC')
    push(saved)
    return null
  })
  function Settings(): React.JSX.Element | null {
    const [bot, setBot] = useState<Bot>({ ...base, lookAround: initial })
    const [open, setOpen] = useState(true)
    push = (next) => setBot((current) => ({ ...current, lookAround: next }))
    return (
      <>
        <button onClick={() => setOpen(false)}>Back</button>
        {open ? <BotLookAroundSection bot={bot} update={update} /> : null}
      </>
    )
  }
  return {
    update,
    saved: () => saved,
    render: () => render(<Settings />),
    /** A save from elsewhere (the bot, another client). */
    external: (next: Partial<BotLookAround>) =>
      act(() => {
        saved = { ...saved, ...next }
        push(saved)
      }),
    close: () => act(() => fireEvent.click(screen.getByRole('button', { name: 'Back' })))
  }
}

beforeEach(() => {
  mocks.status = {
    setting: base.lookAround!,
    upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' }
  }
  mocks.probe.mockReset().mockResolvedValue(true)
})
afterEach(cleanup)

it.each<[string, boolean, boolean]>([
  ['after an acknowledged edit, closing', true, true],
  ['after an acknowledged edit, staying open', true, false],
  ['with no prior edit, closing', false, true]
])('a newer saved schedule wins %s Settings', async (_name, edit, close) => {
  const settings = live(base.lookAround!)
  settings.render()
  if (edit) {
    const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
    fireEvent.focus(hour)
    fireEvent.change(hour, { target: { value: '07' } })
    await act(async () => fireEvent.blur(hour))
    expect(settings.saved().times).toEqual(['07:30', '14:00'])
  }
  settings.external({ times: ['10:00', '16:00'] })
  expect(screen.getAllByRole('textbox', { name: 'Hour' })[0]).toHaveProperty('value', '10')
  const indicator = screen.getByText(/Saved|Not saved/).textContent
  settings.update.mockClear()
  if (close) {
    settings.close()
  }
  await act(async () => {})
  expect({
    indicator,
    writes: settings.update.mock.calls,
    times: settings.saved().times
  }).toEqual({ indicator: 'Saved', writes: [], times: ['10:00', '16:00'] })
})

it.each([true, false])(
  'keeps a preset chosen while a first zone is pending (close before it resolves=%s)',
  async (close) => {
    const zone = deferred()
    mocks.probe.mockReturnValueOnce(zone.promise)
    const unzoned = { ...base.lookAround!, every: 'every-4h' as const, timezone: undefined }
    mocks.status = { setting: unzoned, upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' } }
    const settings = live(unzoned)
    settings.render()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getAllByRole('combobox')[1]!, { target: { value: 'UTC' } })
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'mornings' } })
    if (close) {
      settings.close()
    }
    await act(async () => zone.resolve(true))
    await act(async () => {})
    expect(settings.saved()).toMatchObject({ every: 'mornings', timezone: 'UTC' })
  }
)

it('a preset chosen while a first zone is pending saves nothing if the zone is refused', async () => {
  const zone = deferred()
  mocks.probe.mockReturnValueOnce(zone.promise).mockResolvedValue(false)
  const unzoned = { ...base.lookAround!, every: 'every-4h' as const, timezone: undefined }
  mocks.status = { setting: unzoned, upNext: { running: false, seenAt: 0, hostTimeZone: 'UTC' } }
  const settings = live(unzoned)
  settings.render()
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.change(screen.getAllByRole('combobox')[1]!, { target: { value: 'UTC' } })
  fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'mornings' } })
  settings.close()
  await act(async () => zone.resolve(false))
  await act(async () => {})
  expect(settings.update).not.toHaveBeenCalled()
  expect(settings.saved()).toMatchObject({ every: 'every-4h', timezone: undefined })
})

it.each<[string, () => HTMLElement, string[]]>([
  ['Add', () => screen.getByRole('button', { name: '+ Add time' }), ['09:30', '14:00', '15:00']],
  ['Remove', () => screen.getAllByRole('button', { name: /^Remove/ })[1]!, ['09:30']]
])(
  'a newer saved schedule survives tabbing out after %s with focus kept in the times',
  async (_name, button, afterClick) => {
    const settings = live(base.lookAround!)
    settings.render()
    const target = button()
    fireEvent.focusIn(target)
    await act(async () => fireEvent.click(target))
    expect(settings.saved().times).toEqual(afterClick)
    settings.external({ times: ['10:00', '16:00'] })
    settings.update.mockClear()
    await act(async () => fireEvent.focusOut(screen.getAllByRole('textbox', { name: 'Hour' })[0]!))
    expect({
      writes: settings.update.mock.calls,
      times: settings.saved().times,
      shown: screen
        .getAllByRole<HTMLInputElement>('textbox', { name: 'Hour' })
        .map((field) => field.value)
    }).toEqual({ writes: [], times: ['10:00', '16:00'], shown: ['10', '4'] })
  }
)

const hours = (): string[] =>
  screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Hour' }).map((field) => field.value)

it('adopts subsequent saves once a saved schedule matches the focused single-digit draft', async () => {
  const settings = live(base.lookAround!)
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => hour.focus())
  fireEvent.change(hour, { target: { value: '7' } })

  settings.external({ times: ['07:30', '14:00'] })
  settings.external({ times: ['10:00', '16:00'] })
  const currentHour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  act(() => currentHour.focus())
  await act(async () => currentHour.blur())

  expect(settings.saved().times).toEqual(['10:00', '16:00'])
})

it('a newer saved schedule survives tabbing out after retyping a saved hour', async () => {
  const settings = live(base.lookAround!)
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
  fireEvent.focusIn(hour)
  // "09" over 9:30 is the saved time again: nothing to save.
  fireEvent.change(hour, { target: { value: '09' } })
  settings.external({ times: ['10:00', '16:00'] })
  await act(async () => fireEvent.focusOut(screen.getAllByRole('textbox', { name: 'Hour' })[0]!))
  expect({
    times: settings.saved().times,
    shown: hours(),
    indicator: screen.getByText(/^(Saved|Not saved)$/).textContent
  }).toEqual({ times: ['10:00', '16:00'], shown: ['10', '4'], indicator: 'Saved' })
})

it('a list too close to save stays the shown draft when a newer schedule is saved', async () => {
  const settings = live({ ...base.lookAround!, times: ['09:30', '11:00'] })
  settings.render()
  const hour = screen.getAllByRole('textbox', { name: 'Hour' })[1]!
  fireEvent.focusIn(hour)
  // 10:00 is half an hour from 9:30, so the list can't save; Tab out keeps it as the draft.
  fireEvent.change(hour, { target: { value: '10' } })
  await act(async () => fireEvent.focusOut(hour))
  settings.external({ times: ['12:00', '16:00'] })
  expect({
    times: settings.saved().times,
    shown: hours(),
    indicator: screen.getByText(/^(Saved|Not saved)$/).textContent
  }).toEqual({ times: ['12:00', '16:00'], shown: ['9', '10'], indicator: 'Not saved' })
})

// What Settings shows when it closes is what stays saved: a draft a save already took (even one the
// host refused) gives way to a newer schedule, while typed rows stay the owner's draft and save.
it.each<[string, boolean, boolean, { shown: string[]; indicator: string; times: string[] }]>([
  [
    'a refused save',
    true,
    false,
    { shown: ['10', '4'], indicator: 'Saved', times: ['10:00', '16:00'] }
  ],
  [
    'a refused save, reopened',
    true,
    true,
    { shown: ['10', '4'], indicator: 'Saved', times: ['10:00', '16:00'] }
  ],
  [
    'a typed hour, reopened',
    false,
    true,
    { shown: ['7', '2'], indicator: 'Not saved', times: ['07:30', '14:00'] }
  ],
  [
    'a typed hour',
    false,
    false,
    { shown: ['7', '2'], indicator: 'Not saved', times: ['07:30', '14:00'] }
  ]
])(
  'a newer saved schedule meets %s, then Settings closes',
  async (_name, blur, reopen, expected) => {
    const settings = live(base.lookAround!)
    settings.render()
    const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
    fireEvent.focusIn(hour)
    fireEvent.change(hour, { target: { value: '7' } })
    if (blur) {
      // The host can't be reached for the save on blur; it can by the time Settings closes.
      mocks.probe.mockResolvedValueOnce(false)
      await act(async () => fireEvent.focusOut(hour))
    }
    if (reopen) {
      const toggle = () => screen.getByRole('switch', { name: 'Look around' })
      await act(async () => fireEvent.click(toggle()))
      await act(async () => fireEvent.click(toggle()))
    }
    settings.external({ times: ['10:00', '16:00'] })
    const shown = { shown: hours(), indicator: screen.getByText(/^(Saved|Not saved)$/).textContent }
    settings.close()
    await act(async () => {})
    expect({ ...shown, times: settings.saved().times }).toEqual(expected)
  }
)

it.each([true, false])(
  'a refused sent draft gives way to a preset saved elsewhere, then Custom again (close=%s)',
  async (close) => {
    const settings = live(base.lookAround!)
    settings.render()
    const hour = screen.getAllByRole('textbox', { name: 'Hour' })[0]!
    fireEvent.focusIn(hour)
    fireEvent.change(hour, { target: { value: '7' } })
    mocks.probe.mockResolvedValueOnce(false)
    await act(async () => fireEvent.focusOut(hour))
    // Saved from elsewhere, or read from the host on open: a preset that keeps the Custom times.
    settings.external({ every: 'mornings' })
    await act(async () =>
      fireEvent.change(screen.getAllByRole('combobox')[0]!, {
        target: { value: 'custom' }
      })
    )
    const shown = hours()
    if (close) {
      settings.close()
    }
    await act(async () => {})
    expect({ shown, saved: settings.saved() }).toMatchObject({
      shown: ['9', '2'],
      saved: { every: 'custom', times: ['09:30', '14:00'] }
    })
  }
)
