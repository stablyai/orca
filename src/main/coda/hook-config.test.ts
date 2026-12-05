import { describe, expect, it } from 'vitest'
import { applyCodaManagedHooks, parseCodaHooksTable, removeCodaManagedHooks } from './hook-config'

const managedCommand = 'node /home/alice/.orca/agent-hooks/coda-hook.sh'
const userCommand = 'notify-send user-hook'

describe('parseCodaHooksTable', () => {
  it('omits only the malformed event and keeps the valid ones', () => {
    const content = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ command: userCommand }] }],
        UserPromptSubmit: [{ hooks: null }]
      }
    })
    expect(parseCodaHooksTable(content)).toEqual({
      SessionStart: [{ hooks: [{ command: userCommand }] }]
    })
  })
})

describe('applyCodaManagedHooks', () => {
  it('keeps user handlers alongside the managed entry', () => {
    const content = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ command: userCommand }] }] }
    })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    const table = parseCodaHooksTable(result.content)
    expect(
      table?.SessionStart?.map((group) => group.hooks.map((handler) => handlerCommand(handler)))
    ).toEqual([[userCommand], [managedCommand]])
    expect(result.userOwnedEvents).toEqual(['SessionStart'])
  })

  it('leaves a malformed event untouched instead of deleting its valid user hooks', () => {
    const userGroup = { hooks: [{ command: userCommand }] }
    const content = JSON.stringify({
      hooks: {
        SessionStart: [userGroup, { hooks: null }]
      }
    })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    expect(JSON.parse(result.content).hooks.SessionStart).toEqual([userGroup, { hooks: null }])
    expect(result.userOwnedEvents).toEqual([])
  })

  it('adds the managed entry to an event the file does not mention', () => {
    const content = JSON.stringify({ hooks: {} })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    expect(parseCodaHooksTable(result.content)?.SessionStart?.[0]?.hooks).toEqual([
      { command: managedCommand }
    ])
  })
})

describe('removeCodaManagedHooks', () => {
  it('drops only the managed handler and reports the change', () => {
    const content = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ command: userCommand }, { command: managedCommand }] }] }
    })
    const result = removeCodaManagedHooks(content)
    expect(JSON.parse(result.content).hooks.SessionStart[0].hooks).toEqual([
      { command: userCommand }
    ])
    expect(result.changed).toBe(true)
  })

  it('skips a malformed event without reporting a change', () => {
    const content = JSON.stringify({ hooks: { SessionStart: [{ hooks: null }] } })
    expect(removeCodaManagedHooks(content)).toEqual({ content: expect.any(String), changed: false })
  })
})

function handlerCommand(handler: unknown): string {
  return typeof handler === 'string' ? handler : (handler as { command: string }).command
}
