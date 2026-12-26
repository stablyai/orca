import { expect, it } from 'vitest'
import type { AgentSessionModPaneEvent } from '#shared/agent-session/mod-panes/agent-session-mod-panes'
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

it('presses the same button, and never another, once a second reader has drawn the pane', async () => {
  let last = 0
  let rows = ['delete a', 'open b']
  const pressed: string[] = []
  let live = new Map<number, string>()
  const hub = new ClaudeModPaneHub()
  const connection: ClaudeModPaneConnection = {
    closed: false,
    uiRequest: async (request) => {
      if (request.subtype === 'ui_render') {
        live = new Map(rows.map((label) => [(last += 1), label]))
        const children = [...live].map(([handle, label]) => ({
          type: 'Button',
          props: { label },
          press: { plugin: 'mod', handle }
        }))
        return { tree: { type: 'Box', props: {}, children } }
      }
      if (request.subtype === 'ui_press') {
        const label = live.get(Number(request.handle))
        pressed.push(...(label ? [label] : []))
        return { handled: label !== undefined }
      }
      return {}
    }
  }
  hub.attach('chat', connection, [CLAUDE_UI_SURFACE_CAPABILITY])
  const draw = (columns: number) =>
    hub.act('chat', { action: 'render', paneId: 'files', columns, rows: 30 })
  const press = (handle: number) => hub.act('chat', { action: 'press', plugin: 'mod', handle })
  await draw(60)
  await draw(44)
  await press(2)
  await press(3)
  expect(pressed).toEqual(['open b', 'delete a'])

  rows = ['delete b', 'open b']
  await press(1)
  expect(pressed).toEqual(['open b', 'delete a'])
})
