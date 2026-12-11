// @vitest-environment happy-dom
// A held model pick before the chat is published holds the level agy would carry, unremembered.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  deferred,
  mocks,
  resetCreateMessageFixture,
  start
} from './structured-agent-session-launch-create-message.test-fixture'
import {
  holdStructuredAgentSessionLaunchOption,
  structuredLaunchOptionOverlay,
  structuredLaunchSelectionController
} from './structured-agent-session-launch-options'
import { getStructuredLaunchStateBySessionId } from './structured-agent-session-launch-state-store'
import { getAgentSessionOptionCatalog } from '../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../../../shared/agent-session/options/structured-agent-session-options'
import { createStructuredAgentSessionOptionsWriteOwner } from '../../../../../shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { createStructuredSessionSelectionController } from '../../../../../shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { structuredAgentSessionOptionSnapshot } from '../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'

const levels = (values: string[]) => values.map((value) => ({ value, label: value }))

let restore: (() => void) | undefined
beforeEach(() => {
  restore = resetCreateMessageFixture()
})
afterEach(() => cleanupCreateMessageFixture(restore))

it('holds the carried level with a model picked before publication, unremembered', async () => {
  mocks.call.mockReturnValue(deferred<unknown>().promise)
  const { sessionId } = start()
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  const launch = getStructuredLaunchStateBySessionId(sessionId)!
  const seed = getAgentSessionOptionCatalog('antigravity')!
  // New chats start on Carbon at Medium; Flash offers only Low and High.
  const view = () =>
    applyStructuredAgentSessionOptions(
      createStructuredAgentSessionOptionState('antigravity', seed),
      seed,
      {
        models: [
          {
            id: 'gemini-4-carbon',
            label: 'Carbon',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: levels(['low', 'medium', 'high'])
          },
          {
            id: 'gemini-3.8-flash',
            label: 'Flash',
            isDefault: false,
            efforts: levels(['low', 'high'])
          }
        ],
        current: {
          model: 'gemini-4-carbon',
          defaulted: ['model'],
          ...structuredLaunchOptionOverlay(launch)
        },
        sessionNeverStarted: true
      },
      { newLaunch: true }
    )
  const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
    controller: createStructuredSessionSelectionController(() => {}),
    record: view().record,
    view: view(),
    snapshot: structuredAgentSessionOptionSnapshot(view()),
    ready: true,
    providerStarting: false,
    existingChat: false,
    isCurrentContext: () => true,
    hold: (id, encoded, picker, unremembered) =>
      holdStructuredAgentSessionLaunchOption(sessionId, id, encoded, picker, unremembered),
    flush: () => {},
    revalidate: () => {},
    revalidateOn: 'settled' as const
  }))

  await writer.setOption('model', 'gemini-3.8-flash')
  // agy runs Medium on Flash as Low.
  expect(structuredLaunchOptionOverlay(launch)).toEqual({
    model: 'gemini-3.8-flash',
    effort: 'low'
  })
  const held = structuredLaunchSelectionController(launch)
  expect(held.current('model')?.model).toBe('gemini-3.8-flash')
  expect(held.current('effort')?.model).toBeNull()
})
