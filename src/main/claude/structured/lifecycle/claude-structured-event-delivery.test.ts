import { expect, it, vi } from 'vitest'
import { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'
import { emitClaudeStructuredSessionEvent } from './claude-structured-event-delivery'
import { waitForReplay } from '../dispatch/claude-structured-dispatch-waiters'
import type { ClaudeSession } from '../claude-structured-session-state'
import { nativeChatSessionSkills } from '../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { buildNativeChatPickerItems } from '../../../../shared/native-chat/input/composer/native-chat-picker-items'

const FOLLOW_UP = 'ec94ea32-e87c-4cef-9ff1-be319d2e77a5'

it('settles a follow-up cancelled by the automatic dead-login Stop as not run', async () => {
  const interrupt = vi.fn(async () => ({ cancelled: [FOLLOW_UP] }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the auth-retry Stop reads only these fields.
  const session = {
    capabilities: ['interrupt_cancel_queued_v1'],
    connection: { interrupt },
    translator: {
      currentTurnId: 'turn-a',
      handle: () => {},
      journalPrompts: { markTurnStopped: () => () => {} }
    },
    childWork: { observe: () => {} },
    schedules: { observe: () => {} },
    backgroundTasks: { observe: () => {} },
    commands: { observe: () => false },
    dispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: []
  } as unknown as ClaudeSession
  const { promise } = waitForReplay(session, false, FOLLOW_UP, 'key', 'client-b', null)
  const onDispatchSettledLate = vi.fn()

  emitClaudeStructuredSessionEvent({
    session,
    event: {
      type: 'message',
      sessionId: 'orca-1',
      observedAt: 1_000,
      message: {
        type: 'system',
        subtype: 'api_retry',
        attempt: 3,
        error_status: 401,
        parent_tool_use_id: null
      }
    },
    deps: { onDispatchSettledLate },
    publishChildWork: () => {}
  })

  expect(await promise).toBeNull()
  expect(interrupt).toHaveBeenCalledWith(expect.objectContaining({ cancelQueued: true }))
  expect(onDispatchSettledLate).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'orca-1',
      clientMessageId: 'client-b',
      state: 'rejected',
      unrun: true
    })
  )
  expect(session.dispatchWaiters).toHaveLength(0)
})

it('publishes a mid-chat commands_changed skill straight into the slash menu picker items', () => {
  const catalog = new ClaudeSlashCommandCatalog()
  const publish = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: event delivery reads only these fields for command updates.
  const session = {
    childWork: { observe: () => {} },
    schedules: { observe: () => {} },
    backgroundTasks: { observe: () => {} },
    commands: catalog,
    events: { publish }
  } as unknown as ClaudeSession

  emitClaudeStructuredSessionEvent({
    session,
    event: {
      type: 'message',
      sessionId: 'orca-1',
      observedAt: 1_000,
      message: {
        type: 'system',
        subtype: 'init',
        slash_commands: ['help'],
        skills: ['existing-skill']
      }
    },
    deps: {},
    publishChildWork: () => {}
  })
  publish.mockClear()

  emitClaudeStructuredSessionEvent({
    session,
    event: {
      type: 'message',
      sessionId: 'orca-1',
      observedAt: 2_000,
      message: {
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'help', description: 'Show help' },
          { name: 'existing-skill', description: 'Existing skill' },
          { name: 'mid-chat-skill', description: 'Added mid-chat' }
        ]
      }
    },
    deps: {},
    publishChildWork: () => {}
  })

  expect(publish).toHaveBeenCalledTimes(1)
  const menuSkills = buildNativeChatPickerItems(
    [],
    [],
    '',
    '/',
    nativeChatSessionSkills('claude', catalog.commands)
  )
    .filter((item) => item.kind === 'skill')
    .map((item) => item.name)
  expect(menuSkills).toEqual(['existing-skill', 'mid-chat-skill'])
})
