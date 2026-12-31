// @vitest-environment happy-dom
import { createElement, useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotResultPlace, BotResultPlaces } from '#shared/bots/connectors/bot-result-places'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isSavedPlace,
  matchingPlaces,
  mayBeChannel,
  rowForTyped,
  typedIssueKey
} from './automation-results-choices'
import { AutomationListPicker } from './AutomationListPicker'
import { useBotResultPlaces } from './use-bot-result-places'

const slack = (id: string, name: string): BotResultPlace => ({
  ref: `slack:T1:${id}`,
  app: 'slack',
  name
})
const row = (title: string) => ({ id: title, title })

it('sends results only to the row a person could see picked', () => {
  const rows = [row('#devops'), row('#ops')]
  expect(rowForTyped(rows, '#ops', false)).toBe('#ops')
  expect(rowForTyped(rows, 'op', false)).toBe('#devops')
  // An answer on its way may change the first row, or bring one of the very name.
  expect(rowForTyped(rows, '#ops', true)).toBe('')
  expect(rowForTyped([row('Nowhere'), row('#nowhere')], 'nowhere', false)).toBe('')
  // A group of that name may be missing from the list, and "Nowhere" would turn the delivery off.
  const nowhere = { ...row('Nowhere'), fixed: true as const }
  expect(rowForTyped([nowhere, row('Use “nowhere”')], 'nowhere', false)).toBe('')
  expect(rowForTyped([nowhere, row('Use “now”')], 'now', false)).toBe('Use “now”')
  expect(rowForTyped([nowhere], 'nowhere', false)).toBe('Nowhere')
  expect(rowForTyped([row('#eng-123'), row('ENG-123')], 'ENG-123', false)).toBe('')
})

it('takes a channel named like an issue for a channel', () => {
  expect(typedIssueKey('team-99', false)).toBeUndefined()
  expect(typedIssueKey('team-99', true)).toBe('TEAM-99')
  expect(typedIssueKey('ENG-123', false)).toBe('ENG-123')
  expect(typedIssueKey('https://linear.app/tide/issue/eng-7/x', false)).toBe('ENG-7')
})

it('never takes a listed channel for the place a link names', () => {
  const places = [slack('C12345678', '#ops')]
  for (const link of [
    'https://linear.app/tide/issue/ENG-1/C12345678',
    'https://app.slack.com/client/T2/C12345678'
  ]) {
    expect(matchingPlaces(places, link)).toEqual([])
  }
  expect(mayBeChannel('https://app.slack.com/client/T2/C12345678')).toBe(true)
  expect(mayBeChannel('https://linear.app/tide/issue/ENG-1/C12345678')).toBe(false)
  for (const written of ['C12345678', 'telegram:800101:-1001', 'feishu:cli_1:oc_1', 'Orchard']) {
    expect(mayBeChannel(written)).toBe(true)
  }
})

it('knows the saved place by the id or ref of an older save', () => {
  expect(isSavedPlace('slack:T1:C2', 'C2')).toBe(true)
  expect(isSavedPlace('lark:cli_1:oc_1', 'feishu:cli_1:oc_1')).toBe(true)
  expect(isSavedPlace('discord:7:2', '2')).toBe(false)
  expect(isSavedPlace('slack:T2:C2', 'slack:T1:C2')).toBe(false)
})

type Asked = { botId: string; query?: string; saved?: string }
const waiting: { asked: Asked; answer: (places: BotResultPlaces | null) => Promise<void> }[] = []
beforeEach(() => {
  vi.useFakeTimers()
  waiting.length = 0
  Object.assign(window, {
    api: {
      runtime: {
        call: ({ params }: { params: Asked }) =>
          new Promise((resolve, reject) =>
            waiting.push({
              asked: params,
              answer: (result) =>
                act(async () => {
                  if (result) {
                    resolve({ ok: true, id: '1', result, _meta: { runtimeId: 'r' } })
                  } else {
                    reject(new Error('no answer'))
                  }
                })
            })
          )
      }
    }
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it('drops every answer to another search, opening or saved place', async () => {
  const start = { search: '', saved: '', canList: true }
  const { result, rerender } = renderHook(
    (now: typeof start) =>
      useBotResultPlaces({ botId: 'bot-1', hostId: LOCAL_EXECUTION_HOST_ID, ...now }),
    { initialProps: start }
  )
  act(() => result.current.load())
  await pass(0)
  await waiting.shift()!.answer({ places: [slack('C1', '#releases')] })

  rerender({ ...start, search: 'ops' })
  expect(result.current.searching).toBe(true)
  await pass(300)
  const ops = waiting.shift()!
  rerender({ ...start, search: 'opsroom' })
  await ops.answer({ places: [slack('C9', '#ops')] })
  expect(result.current).toMatchObject({ found: [], searching: true })
  await pass(300)
  await waiting.shift()!.answer({ places: [slack('C8', '#opsroom')] })
  expect(result.current.found).toHaveLength(1)
  rerender(start)
  expect(result.current).toMatchObject({ found: [], searching: false })

  // An answer to the opening before this one comes last.
  act(() => result.current.load())
  await pass(0)
  act(() => result.current.load())
  await pass(0)
  const [before, now] = waiting.splice(0)
  await now!.answer({ places: [] })
  await before!.answer({ places: [slack('C1', '#releases')] })
  expect(result.current).toMatchObject({ listed: [], loading: false })
})

it('calls a place gone only by an answer about it, once its computer can answer', async () => {
  const start = { search: '', saved: 'slack:T1:C2', canList: false }
  const { result, rerender } = renderHook(
    (now: typeof start) =>
      useBotResultPlaces({ botId: 'bot-1', hostId: LOCAL_EXECUTION_HOST_ID, ...now }),
    { initialProps: start }
  )
  await pass(0)
  expect(waiting).toEqual([])
  expect(result.current).toMatchObject({ saved: undefined, typedOnly: true })
  rerender({ ...start, canList: true })
  await pass(0)
  const first = waiting.shift()!
  expect(first.asked).toEqual({ botId: 'bot-1', saved: 'slack:T1:C2' })
  await first.answer({ places: [], saved: { gone: true } })
  expect(result.current.saved).toEqual({ gone: true })
  rerender({ ...start, canList: true, saved: 'slack:T1:C3' })
  expect(result.current.saved).toBeUndefined()
  act(() => result.current.load())
  await pass(0)
  await waiting.shift()!.answer(null)
  expect(result.current).toMatchObject({ saved: undefined, failed: true })
})

it('checks the saved place an editor reads only after it opened', async () => {
  const { result, rerender } = renderHook(
    (saved: string) =>
      useBotResultPlaces({
        botId: 'bot-1',
        canList: true,
        hostId: LOCAL_EXECUTION_HOST_ID,
        search: '',
        saved
      }),
    { initialProps: '' }
  )
  await pass(0)
  expect(waiting).toEqual([])
  rerender('slack:T1:C2')
  await pass(0)
  await waiting.shift()!.answer({ places: [], saved: { gone: true } })
  expect(result.current.saved).toEqual({ gone: true })
})

it('drops the answers of another computer that has the same bot', async () => {
  const computers: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, 'runtime:env-b']
  const { result, rerender } = renderHook(
    (at: number) =>
      useBotResultPlaces({
        botId: 'bot-1',
        canList: true,
        hostId: computers[at]!,
        search: '',
        saved: 'slack:T1:C2'
      }),
    { initialProps: 0 }
  )
  await pass(0)
  await waiting.shift()!.answer({ places: [slack('C1', '#here')], saved: { gone: true } })
  expect(result.current).toMatchObject({ loading: false, saved: { gone: true } })
  rerender(1)
  expect(result.current).toMatchObject({ listed: null, loading: true, saved: undefined })
})

it('forgets the row a person moved to as soon as the search is edited', async () => {
  const picked: string[] = []
  const rows = ['#devops', '#ops'].map((title) => ({
    ...row(title),
    icon: null,
    onPick: () => picked.push(title)
  }))
  function Form() {
    const [value, onChange] = useState('')
    return createElement(AutomationListPicker, {
      label: 'Send results to',
      chosen: undefined,
      selectedId: '',
      sections: [{ key: 'joined', rows }],
      search: { value, placeholder: '', onChange },
      waiting: value !== '',
      failure: null,
      onRetry: () => {},
      error: null,
      onOpen: () => {}
    })
  }
  const { getByRole } = render(createElement(Form))
  fireEvent.click(getByRole('combobox'))
  await pass(0)
  const input = document.querySelector('[cmdk-input]')!
  const lit = () =>
    [...document.querySelectorAll('[cmdk-item][aria-selected="true"]')].map((x) => x.textContent)
  fireEvent.change(input, { target: { value: 'op' } })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  await pass(0)
  expect(lit()).toEqual(['#devops'])
  fireEvent.change(input, { target: { value: 'ops' } })
  fireEvent.change(input, { target: { value: 'op' } })
  await pass(0)
  expect(lit()).toEqual([])
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(picked).toEqual([])
})
