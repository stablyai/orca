import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import {
  confirmTemplateQualification,
  isRefusal,
  runGh,
  waitForAdhocDraft,
  waitForMacPublication,
  waitForTemplate
} from './github-refusals.mjs'

const START = Date.parse('2026-12-31T03:25:07Z')
const MINUTE = 60_000

const refusal = (headers = {}, status = 403) =>
  Object.assign(new Error('API rate limit exceeded for installation.'), {
    status,
    response: { headers }
  })
const lane = (conclusion, status = 'completed') => ({
  name: 'orcad-template / qualify / desktop_template',
  status,
  conclusion
})

/** Answers in order; the last one repeats. The clock moves only while the wait pauses. */
function standIn(jobAnswers) {
  const pauses = []
  const outputs = {}
  let time = START
  let asked = 0
  const actions = { listJobsForWorkflowRun: 'jobs', listWorkflowRunArtifacts: 'artifacts' }
  const github = {
    rest: { actions },
    paginate: async (route) => {
      if (route === 'artifacts') {
        return [{ name: 'orcad-template', expired: false }]
      }
      const answer = jobAnswers[Math.min(asked++, jobAnswers.length - 1)]
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    }
  }
  const core = { warning: () => {}, setOutput: (name, value) => (outputs[name] = value) }
  const context = { repo: { owner: 'o', repo: 'r' }, runId: 1 }
  const clock = {
    now: () => time,
    sleep: async (ms) => {
      pauses.push(ms)
      time += ms
    }
  }
  return { tools: { github, context, core }, clock, pauses, outputs, asked: () => asked }
}

it('waits for the reset GitHub names, even past the usual 30 minutes, then lets a qualified build through', async () => {
  const reset = String((START + 50 * MINUTE) / 1000)
  const s = standIn([
    refusal({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }),
    [lane('success')]
  ])
  await confirmTemplateQualification(s.tools, s.clock)
  expect(s.pauses).toEqual([50 * MINUTE + 2000])
  expect(s.outputs).toEqual({})
})

it('grows its pauses after 5xx answers and respects retry-after', async () => {
  const s = standIn([
    refusal({}, 502),
    refusal({}, 502),
    refusal({ 'retry-after': '90' }, 429),
    [lane('success')]
  ])
  await confirmTemplateQualification(s.tools, s.clock)
  expect(s.pauses).toEqual([15_000, 30_000, 90_000])
})

it('keeps the signed draft only when GitHub never answered', async () => {
  const s = standIn([refusal()])
  await expect(confirmTemplateQualification(s.tools, s.clock)).rejects.toThrow('kept refusing')
  expect(s.outputs).toEqual({ refused: 'true' })
  expect(s.clock.now() - START).toBeLessThan(70 * MINUTE)
})

it('fails an unqualified build at once and lets its draft be deleted, also after a refusal', async () => {
  const s = standIn([refusal(), [lane('failure')]])
  await expect(confirmTemplateQualification(s.tools, s.clock)).rejects.toThrow(
    'Template qualification failed'
  )
  expect(s.asked()).toBe(2)
  expect(s.outputs).toEqual({})
})

it('never passes a build whose lanes are missing or unfinished', async () => {
  for (const jobs of [[], [lane(null, 'in_progress')]]) {
    const s = standIn([jobs])
    await expect(confirmTemplateQualification(s.tools, s.clock)).rejects.toThrow('Timed out')
    expect(s.outputs).toEqual({})
  }
})

it('keeps a builder waiting only for a reset that is near, else keeps its draft for a rerun', async () => {
  const resetIn = (minutes) =>
    refusal({
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': String((START + minutes * MINUTE) / 1000)
    })
  const draft = [{ name: 'prepare-adhoc-mac-release', status: 'completed', conclusion: 'success' }]
  const near = standIn([resetIn(9), draft])
  await waitForAdhocDraft(near.tools, near.clock)
  expect(near.pauses).toEqual([9 * MINUTE + 2000])
  const far = standIn([resetIn(50)])
  await expect(waitForTemplate(far.tools, far.clock)).rejects.toThrow('kept refusing')
  expect(far.pauses).toEqual([])
  expect(far.outputs).toEqual({ refused: 'true' })
})

it('never signs without a qualified draft or template', async () => {
  const draft = [{ name: 'prepare-adhoc-mac-release', status: 'completed', conclusion: 'skipped' }]
  const noDraft = standIn([refusal(), draft])
  await expect(waitForAdhocDraft(noDraft.tools, noDraft.clock)).rejects.toThrow('did not succeed')
  const unqualified = standIn([refusal(), [lane('failure')]])
  await expect(waitForTemplate(unqualified.tools, unqualified.clock)).rejects.toThrow(
    'Template qualification failed'
  )
  expect({ ...noDraft.outputs, ...unqualified.outputs }).toEqual({})
})

it('does not take a missing permission for a refusal', () => {
  const denied = Object.assign(new Error('Resource not accessible by integration'), { status: 403 })
  expect(isRefusal(denied)).toBe(false)
})

it('publishes the other platforms after a refusal, but never without a live macOS release', async () => {
  const mac = (conclusion, publish) => [
    {
      name: 'mac',
      status: 'completed',
      conclusion,
      steps: [{ name: 'Publish the verified release', conclusion: publish }]
    }
  ]
  const wait = (answers, channel) => {
    const s = standIn(answers)
    return waitForMacPublication(s.tools, { macJob: 'mac', channel }, s.clock)
  }
  await wait([refusal(), mac('success', 'success')], 'adhoc')
  await wait([refusal(), mac('failure', 'success')], 'hourly')
  await expect(wait([mac('failure', 'success')], 'adhoc')).rejects.toThrow('did not succeed')
  await expect(wait([mac('failure', 'skipped')], 'hourly')).rejects.toThrow('did not succeed')
})

it('repeats a refused gh command and reports only refusals as such', async () => {
  const sleep = async () => {}
  const answers = (...list) => {
    let n = 0
    return () => list[Math.min(n++, list.length - 1)]
  }
  const refused = { status: 1, stderr: 'HTTP 403: API rate limit exceeded' }
  const ok = { status: 0, stdout: 'done', stderr: '' }
  expect(await runGh([], { run: answers(refused, ok), sleep })).toMatchObject({ stdout: 'done' })
  let time = 0
  const clock = { now: () => time, sleep: async (ms) => void (time += ms) }
  expect(await runGh([], { run: answers(refused), ...clock })).toMatchObject({
    status: 1,
    refused: true
  })
  const missing = { status: 1, stderr: 'release not found' }
  expect(await runGh([], { run: answers(missing, ok), sleep })).toMatchObject({
    status: 1,
    refused: false
  })
})

it('stops a stalled gh command and keeps the signed draft', async () => {
  const stalled = (_command, _args, options) =>
    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], options)
  expect(await runGh([], { run: stalled, totalMs: 200 })).toMatchObject({
    status: 1,
    refused: true
  })
})
