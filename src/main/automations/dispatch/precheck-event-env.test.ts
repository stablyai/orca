import { describe, expect, it } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { runAutomationRequestPrecheck } from './automation-dispatch-request'

const EVENT: AutomationRunEvent = {
  triggerId: 't1',
  source: 'github',
  event: 'ci_failed',
  key: 'k1',
  subject: 'acme/web#482',
  place: 'acme/web#482',
  url: 'https://github.com/acme/web/actions/runs/9',
  text: 'check "build" failed',
  occurredAt: 0
}

const CHECK = `node -e "const e=JSON.parse(process.env.ORCA_EVENT_JSON);process.exit(process.env.ORCA_EVENT_KIND==='ci_failed'&&process.env.ORCA_EVENT_REPO==='acme/web'&&process.env.ORCA_EVENT_URL===e.url&&e.text==='check \\"build\\" failed'?0:1)"`

function precheckFor(trigger: AutomationRun['trigger'], command: string): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck path reads only these fields.
  const automation = {
    id: 'a1',
    precheck: { command, timeoutSeconds: 20 },
    executionTargetType: 'local'
  } as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck path reads only these fields.
  const run = { id: 'r1', automationId: 'a1', trigger, event: EVENT } as AutomationRun
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck path calls only these two store reads.
  const store = {
    listAutomations: () => [automation],
    listAutomationRuns: () => [run]
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck path reads only cwd of a resolved target.
  const target = { ok: true, cwd: process.cwd() } as unknown as AutomationRunTargetResult
  return runAutomationRequestPrecheck(store, 'a1', 'r1', () => target)
}

describe('precheck before an event run', () => {
  it('runs the command with the event in its environment, and exit 0 passes', async () => {
    expect(await precheckFor('event', CHECK)).toMatchObject({ exitCode: 0, error: null })
  })

  it('reports another exit code as the reason to skip', async () => {
    expect(await precheckFor('event', 'node -e "process.exit(3)"')).toMatchObject({ exitCode: 3 })
  })

  it('leaves a manual run without a precheck', async () => {
    expect(await precheckFor('manual', CHECK)).toBeNull()
  })
})
