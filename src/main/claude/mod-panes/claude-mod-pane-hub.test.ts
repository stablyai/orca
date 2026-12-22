import { expect, it, vi } from 'vitest'
import type { AgentSessionModPaneEvent } from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { CLAUDE_UI_SURFACE_CAPABILITY } from './claude-mod-pane-frames'
import { ClaudeModPaneHub } from './claude-mod-pane-hub'
import type { ClaudeModPaneConnection } from './claude-mod-pane-surface'

type Answer = Parameters<NonNullable<ClaudeModPaneConnection['answerUiAsks']>>[0]

it('tells what a press asks for to the window that pressed, and to no other reader', async () => {
  let ask: Answer | null = null
  let pressId: unknown
  const hub = new ClaudeModPaneHub()
  const connection: ClaudeModPaneConnection = {
    closed: false,
    uiRequest: async (request) => {
      pressId = request.press_id ?? pressId
      return {}
    },
    answerUiAsks: (answer) => {
      ask = answer
      return true
    }
  }
  hub.attach('chat', connection, [CLAUDE_UI_SURFACE_CAPABILITY])
  const heard: Record<string, AgentSessionModPaneEvent[]> = { pressed: [], other: [], unnamed: [] }
  const stop = hub.subscribe('chat', (event) => heard.pressed.push(event), 'pressed')
  hub.subscribe('chat', (event) => heard.other.push(event), 'other')
  hub.subscribe('chat', (event) => heard.unnamed.push(event))
  await hub.act('chat', { action: 'press', plugin: 'mod', handle: 1, reader: 'pressed' })

  const take = (): unknown =>
    ask?.('ui_copy', { text: 'secret', answers_press: pressId }, new AbortController().signal)
  const copied = take()
  const asked = heard.pressed.find((event) => event.type === 'ask')
  expect(asked).toMatchObject({ reader: 'pressed', ask: { kind: 'copy', text: 'secret' } })
  expect(JSON.stringify([heard.other, heard.unnamed])).not.toContain('secret')
  const askId = asked?.askId ?? ''
  const claim = await hub.act('chat', { action: 'claim', askId })
  const claimId = claim.status === 'ok' ? (claim.claimId ?? '') : ''
  await hub.act('chat', { action: 'answer', askId, claimId, done: true })
  expect(await copied).toEqual({ copied: true })

  // The window that pressed has gone: nobody else is asked in its place.
  stop()
  expect(await take()).toEqual({ copied: false })
  expect(JSON.stringify([heard.other, heard.unnamed])).not.toContain('secret')
})

it('ends the turn of a pane left waiting by a failed attach, unless that pane closed or was focused', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const pane = { id: 'ask', title: 'Ask', plugin: 'mod' }
  const push = (panes: object[], focus?: string): Record<string, unknown> => ({
    type: 'system',
    subtype: 'ui_panes',
    panes,
    focus_requested_id: focus
  })
  for (const [later, focuses, ended] of [
    [push([pane]), false, 1],
    [push([]), false, 0],
    [push([pane]), true, 0]
  ] as const) {
    const hub = new ClaudeModPaneHub()
    const endTurn = vi.fn()
    const connection: ClaudeModPaneConnection = {
      closed: false,
      uiRequest: async ({ subtype }) => {
        if (subtype !== 'ui_pane_focus') {
          throw new Error('no answer')
        }
        return {}
      }
    }
    hub.attach('chat', connection, [CLAUDE_UI_SURFACE_CAPABILITY])
    expect(hub.observe('chat', connection, push([pane], 'ask'), endTurn)).toBe(true)
    hub.observe('chat', connection, later)
    if (focuses) {
      await hub.act('chat', { action: 'focus', paneId: 'ask' })
    }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(endTurn).toHaveBeenCalledTimes(ended)
  }
  vi.useRealTimers()
})
