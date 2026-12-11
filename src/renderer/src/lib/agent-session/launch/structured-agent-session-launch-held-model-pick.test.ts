// @vitest-environment happy-dom
// A held model pick before the chat is published drops held levels the picked model lacks.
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
  structuredLaunchOptionOverlay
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
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session/options/protocol/agent-session-options-result'

const levels = (values: string[]) => values.map((value) => ({ value, label: value }))
// New chats start on Carbon at Medium; Flash offers only Low and High, Orchestrator no level.
const MODELS: AgentSessionOptionsResult['models'] = [
  {
    id: 'gemini-4-carbon',
    label: 'Carbon',
    isDefault: true,
    defaultEffort: 'medium',
    efforts: levels(['low', 'medium', 'high'])
  },
  {
    id: 'gemini-4-neon',
    label: 'Neon',
    isDefault: false,
    efforts: levels(['low', 'medium', 'high', 'xhigh'])
  },
  { id: 'gemini-3.8-flash', label: 'Flash', isDefault: false, efforts: levels(['low', 'high']) },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator', isDefault: false, efforts: [] }
]

let restore: (() => void) | undefined
beforeEach(() => {
  restore = resetCreateMessageFixture()
})
afterEach(() => cleanupCreateMessageFixture(restore))

it('never holds Medium under Flash after Carbon at Medium, then Neon, then Flash', async () => {
  mocks.call.mockReturnValue(deferred<unknown>().promise)
  const { sessionId } = start()
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled())
  const launch = getStructuredLaunchStateBySessionId(sessionId)!
  const seed = getAgentSessionOptionCatalog('antigravity')!
  // The picker's view: the chat's answer with the held picks so far on top.
  const view = () =>
    applyStructuredAgentSessionOptions(
      createStructuredAgentSessionOptionState('antigravity', seed),
      seed,
      {
        models: MODELS,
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

  await writer.setOption('model', 'gemini-4-neon')
  expect(structuredLaunchOptionOverlay(launch)).toEqual({
    model: 'gemini-4-neon',
    effort: 'medium'
  })
  await writer.setOption('model', 'gemini-3.8-flash')
  // agy runs Medium on Flash as Low; the held Medium is dropped, not sent.
  expect(structuredLaunchOptionOverlay(launch)).toEqual({
    model: 'gemini-3.8-flash',
    effort: 'low'
  })
  // A model with no levels drops the held level rather than sending one it lacks.
  await writer.setOption('model', 'gemini-pro-orchestrator')
  expect(structuredLaunchOptionOverlay(launch)).toEqual({ model: 'gemini-pro-orchestrator' })
})
