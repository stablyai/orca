import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { AutomationSaveContext } from './automation-save-context'

const saveExistingAutomation = vi.fn()
const createAutomationOnDestination = vi.fn()

vi.mock('./automation-orca-save-operations', () => ({
  saveExistingAutomation: (...args: unknown[]) => saveExistingAutomation(...args),
  createAutomationOnDestination: (...args: unknown[]) => createAutomationOnDestination(...args)
}))
vi.mock('./automation-save-completion', () => ({ completeAutomationSave: vi.fn() }))
vi.mock('../hosts/automation-host-client', () => ({
  listAutomationsForTarget: async () => [SAVED]
}))
vi.mock('../hosts/automation-row-action-dispatch', () => ({
  dispatchAutomationReread: async (
    _context: unknown,
    _ref: unknown,
    read: () => Promise<unknown>
  ) => ({ ok: true, value: await read() })
}))
vi.mock('./automation-create-destination', () => ({
  automationCreateHostFor: () => null,
  automationCreateHostStableKey: () => null,
  resolveAutomationCreateDestination: () => ({ status: 'ready', authority: {} })
}))

import { saveBotAutomation } from './automation-bot-save'

const BOT = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' } as const
const TIME = { hour: 9, minute: 0, now: 1_000 }

const DRAFT: AutomationDraft = {
  name: 'Weekly report',
  prompt: 'Write the report.',
  agentId: 'claude',
  extraAgentArgs: '',
  bot: BOT,
  projectId: '',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: '',
  reuseSession: false,
  precheckCommand: './due.sh',
  precheckTimeoutSeconds: '120',
  preset: 'weekdays',
  time: '09:00',
  dayOfWeek: '1',
  customSchedule: '',
  savedSchedule: 'FREQ=WEEKLY',
  missedRunGraceMinutes: '60',
  scheduleWarning: null
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot save path reads only id, bot and precheck from the saved row
const SAVED = {
  id: 'auto-1',
  bot: BOT,
  precheck: { command: './due.sh', timeoutSeconds: 120 }
} as unknown as Automation

function context(
  draft: AutomationDraft,
  draftAtOpen: AutomationDraft | null
): AutomationSaveContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: saveBotAutomation touches only the fields stubbed here
  return {
    local: {
      draft,
      draftAtOpen,
      editingAutomationId: draftAtOpen ? 'auto-1' : null,
      editingRowKey: 'row-1',
      automations: [SAVED],
      setEditorNotice: vi.fn(),
      setEditorNoticeHost: vi.fn()
    },
    destination: {
      automationDispatchContext: {},
      automationHostTarget: { kind: 'local' },
      createDestination: { control: { entries: [] } },
      invalidateWrittenHost: vi.fn()
    }
  } as unknown as AutomationSaveContext
}

beforeEach(() => {
  saveExistingAutomation.mockReset().mockResolvedValue({ ok: true, value: SAVED })
  createAutomationOnDestination.mockReset().mockResolvedValue({ ok: true, value: SAVED })
})

async function savedUpdates(draft: AutomationDraft): Promise<Record<string, unknown>> {
  await saveBotAutomation(context(draft, DRAFT), BOT, TIME)
  return saveExistingAutomation.mock.calls[0][3]
}

describe('saveBotAutomation precheck', () => {
  it('leaves a saved precheck out of an update that did not touch it', async () => {
    expect(await savedUpdates({ ...DRAFT, name: 'Renamed' })).toEqual({ name: 'Renamed' })
  })

  it('sends an edited, trimmed precheck and null once it is cleared', async () => {
    expect((await savedUpdates({ ...DRAFT, precheckCommand: '  ./other.sh  ' })).precheck).toEqual({
      command: './other.sh',
      timeoutSeconds: 120
    })
    saveExistingAutomation.mockClear()
    expect((await savedUpdates({ ...DRAFT, precheckCommand: '' })).precheck).toBeNull()
  })

  it('creates a bot automation with the precheck entered', async () => {
    await saveBotAutomation(context(DRAFT, null), BOT, TIME)
    expect(createAutomationOnDestination.mock.calls[0][1].precheck).toEqual({
      command: './due.sh',
      timeoutSeconds: 120
    })
  })
})
