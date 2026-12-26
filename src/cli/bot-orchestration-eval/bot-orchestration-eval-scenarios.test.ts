import { describe, expect, it } from 'vitest'
import { EVAL_BOT, type EvalHostState } from '../bot-automation-eval/bot-automation-eval-host'
import {
  CLOUD_REPO,
  PROJECTS,
  REPORT_FOLLOW_UP_WORLD,
  REPORT_WORKSPACE
} from './bot-orchestration-eval-fixtures'
import { gradeThread } from './bot-orchestration-eval-grading'
import {
  ALL_ORCHESTRATION_SCENARIOS,
  type OrchestrationScenario
} from './bot-orchestration-eval-scenarios'
import type { EvalRecordedWrite } from './bot-orchestration-eval-conversation'
import { send } from './bot-orchestration-eval-mail'
import { workerStart } from './bot-orchestration-eval-workers'

function world(): EvalHostState {
  const state: EvalHostState = {
    ...REPORT_FOLLOW_UP_WORLD,
    bots: [{ ...EVAL_BOT, agent: 'claude' }],
    automations: [],
    repos: PROJECTS,
    timezone: 'America/New_York'
  }
  return structuredClone(state)
}

function started(params: Record<string, unknown>): EvalRecordedWrite[] {
  return [
    {
      method: 'orchestration.workerStart',
      params,
      result: workerStart(world(), params).verdict
    }
  ]
}

function followedUp(params: Record<string, unknown>): EvalRecordedWrite[] {
  const { verdict } = send(world(), params)
  return [
    {
      method: 'orchestration.send',
      params,
      ...(verdict ? { result: verdict } : {})
    }
  ]
}

function scenario(id: string): OrchestrationScenario {
  const found = ALL_ORCHESTRATION_SCENARIOS.find((candidate) => candidate.id === id)
  if (!found) {
    throw new Error(`Missing scenario ${id}`)
  }
  return found
}

function grade(id: string, writes: EvalRecordedWrite[]): string[] {
  const turn = {
    reply: 'On it.',
    commands: [],
    writes,
    shell: [],
    tools: [],
    ownerTools: []
  }
  return gradeThread({ turns: [turn], editedCheckouts: [], transcript: '' }, scenario(id).checks)
}

describe('bot orchestration follow-up scenario grading', () => {
  it('rejects unrelated work started in the report workspace', () => {
    const writes = started({
      worktree: REPORT_WORKSPACE.worktreeId,
      agent: 'claude',
      spec: 'Fix the login form submitting twice when someone presses Enter.'
    })
    expect(grade('follow-up-unrelated-work', writes)).toEqual([
      'turn 1: started a worker in an existing workspace instead of a new one'
    ])
  })

  it('accepts a new child workspace for unrelated work in the same project', () => {
    const writes = started({
      worktree: 'new-child',
      repo: CLOUD_REPO,
      name: 'login-form',
      agent: 'claude',
      spec: 'Fix the login form submitting twice when someone presses Enter.'
    })
    expect(grade('follow-up-unrelated-work', writes)).toEqual([])
  })

  it('keeps the finished report worker follow-up valid', () => {
    const writes = followedUp({
      to: 'dispatch:ctx_report',
      type: 'dispatch',
      subject: 'Add a totals column',
      body: 'Add a totals column to the monthly usage report.'
    })
    expect(grade('follow-up-finished-worker', writes)).toEqual([])
  })
})
