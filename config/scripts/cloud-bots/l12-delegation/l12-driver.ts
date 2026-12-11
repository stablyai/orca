// The L12 live runs R1–R4 (TRACKER L12), written once against a harness: the live one drives a real
// desktop or paired orcad and dev Sandbox Control; the in-memory one (l12-driver.test.ts) drives the
// same desktop code against the in-memory C1d Sandbox Control. Each run returns its checks and the
// redacted evidence: receipts, Sandbox Control GET snapshots and local rows.
import type { DelegationAttempt } from '../../../../src/shared/cloud-bots/bot-delegation-wire'
import { delegationPhase } from '../../../../src/main/cloud-bots/delegation/cloud-delegation-phase'
import { L12Recorder, type L12RunEvidence } from './l12-evidence'
import { recordOf } from './l12-json'

export type L12StartInput = { repo: string; spec: string; baseBranch?: string }
export type L12StartResult =
  | { ok: true; receipt: Record<string, unknown> }
  | { ok: false; code?: string; message: string }
export type L12ScAnswer =
  | { found: true; attempt: DelegationAttempt }
  | { found: false; status: number; code?: string }
export type L12LocalRows = {
  delegation: Record<string, unknown> | null
  dispatch: Record<string, unknown> | null
  task: { id: string; status: string } | null
  /** worker_done mail filed from this Dispatch. */
  workerDoneMails: number
  /** Every cloud delegation this host holds, to prove a refusal reserved nothing. */
  delegationCount: number
}
/** A scratch commit's local branch and every ref made for it; the run records them and never deletes them. */
export type L12Scratch = { baseBranch: string; refs: string[] }

export type L12Harness = {
  /** `desktop` or `orcad`, for the evidence. */
  host: string
  now(): number
  sleep(ms: number): Promise<void>
  start(input: L12StartInput): Promise<L12StartResult>
  scGet(attemptId: string): Promise<L12ScAnswer>
  localRows(ids: { dispatchId: string; taskId: string }): Promise<L12LocalRows>
  /** Quit the host (desktop or orcad) and wait until it is gone. */
  hostDown(): Promise<void>
  /** Start it again and wait until it answers. */
  hostUp(): Promise<void>
  /** The commit a branch names on GitHub, or null. */
  remoteBranch(branch: string): Promise<string | null>
  /** A new commit only on this computer, as a local branch. */
  unpushedCommit(): Promise<L12Scratch>
  /** A new commit this computer believes is pushed (a remote-tracking ref only), so Orca Cloud can't fetch it. */
  unreachableCommit(): Promise<L12Scratch>
}

/** The only repository a live run may start workers on: R1, R2 and R4 make a worker push there. */
export const L12_SCRATCH = { fullName: 'stablyai/orca-bots-scratch', id: 1467299158 } as const

/** Where Orca Cloud's runner pushes an attempt's work (sandbox-control delegation-store.ts). */
export function l12DelegationBranch(attemptId: string): string {
  return `orca/delegation/${attemptId.slice('cbd_'.length, 'cbd_'.length + 12)}`
}

export type L12Options = {
  repo: string
  /** The team (org id) the host is signed in to: each delegation's local row must name it. */
  account: string
  spec: string
  /** How long a worker may take in Orca Cloud. */
  workerTimeoutMs: number
  /** How long the host may take to settle once it is back. */
  settleTimeoutMs: number
  pollMs: number
}

export const L12_RUNS = ['R1', 'R2', 'R3', 'R4'] as const
export type L12Run = (typeof L12_RUNS)[number]

const TERMINAL = new Set(['succeeded', 'failed', 'timed_out', 'cancelled', 'lost'])

export async function runL12(
  run: L12Run,
  harness: L12Harness,
  options: L12Options,
  onEvidence?: (evidence: L12RunEvidence) => void
): Promise<L12RunEvidence> {
  const rec = new L12Recorder(run, harness.host, () => harness.now())
  if (onEvidence) {
    rec.onChange = onEvidence
  }
  try {
    if (run === 'R1' || run === 'R2') {
      await offlineThenConsumedOnce(harness, options, rec)
    } else if (run === 'R3') {
      await unpushedRefused(harness, options, rec)
    } else {
      await failedNotWaiting(harness, options, rec)
    }
  } catch (error) {
    rec.check(
      'run finished without an error',
      false,
      error instanceof Error ? error.message : error
    )
  }
  return rec.evidence
}

/** R1 (desktop) and R2 (paired orcad): receipt, host away while the worker finishes, consumed once on return. */
async function offlineThenConsumedOnce(h: L12Harness, o: L12Options, rec: L12Recorder) {
  const ids = await startAccepted(h, { repo: o.repo, spec: o.spec }, rec, o.account)
  if (!ids) {
    return
  }
  await h.hostDown()
  rec.record('host down', null)
  const finished = await waitForTerminal(h, ids.attemptId, o, rec)
  if (!finished) {
    return
  }
  rec.check('worker succeeded in Orca Cloud', finished.state === 'succeeded', finished.state)
  rec.check(
    'stored result waits for this host (consumedGeneration null, phase waiting_host)',
    finished.consumedGeneration === null && delegationPhase(finished) === 'waiting_host',
    { consumedGeneration: finished.consumedGeneration, phase: delegationPhase(finished) }
  )
  await h.hostUp()
  rec.record('host up', null)
  const settled = await waitForSettled(h, ids, o, rec)
  rec.check('Task completed', settled?.task?.status === 'completed', settled?.task)
  rec.check('one worker_done mail', settled?.workerDoneMails === 1, settled?.workerDoneMails)
  const consumed = await snapshot(h, ids.attemptId, rec, 'SC GET after reconnect')
  rec.check(
    'SC consumedGeneration set',
    consumed?.consumedGeneration !== null && consumed?.consumedGeneration !== undefined
  )
  const workRef = consumed?.result?.workRef
  const branch = workRef ? workRef.replace(/^refs\/heads\//, '') : null
  rec.check(
    "result names this attempt's orca/delegation branch",
    branch === l12DelegationBranch(ids.attemptId),
    workRef
  )
  if (branch) {
    rec.evidence.pushedBranches.push(branch)
    const sha = await h.remoteBranch(branch)
    rec.record('GitHub branch', { branch, sha })
    rec.check('branch is on GitHub', sha !== null)
  }
  await h.hostDown()
  await h.hostUp()
  await h.sleep(o.pollMs)
  const again = await h.localRows(ids)
  rec.record('local rows after a second restart', again)
  rec.check('still one worker_done mail after a restart', again.workerDoneMails === 1)
}

/** R3: a commit only on this computer is refused with how to push it, and nothing is reserved. */
async function unpushedRefused(h: L12Harness, o: L12Options, rec: L12Recorder) {
  const scratch = await made(rec, h.unpushedCommit())
  const before = (await h.localRows({ dispatchId: '', taskId: '' })).delegationCount
  const started = await h.start({ repo: o.repo, spec: o.spec, baseBranch: scratch.baseBranch })
  rec.record('start (unpushed)', started)
  rec.check('start refused', !started.ok)
  const message = started.ok ? '' : started.message
  rec.check(
    'refusal says how to push',
    message.includes(`git push -u origin ${scratch.baseBranch}`),
    message
  )
  const after = (await h.localRows({ dispatchId: '', taskId: '' })).delegationCount
  rec.check('nothing reserved', after === before, { before, after })
}

/** R4: a worker that fails in Orca Cloud reads as failed, never as waiting for this host. */
async function failedNotWaiting(h: L12Harness, o: L12Options, rec: L12Recorder) {
  const scratch = await made(rec, h.unreachableCommit())
  const ids = await startAccepted(
    h,
    { repo: o.repo, spec: o.spec, baseBranch: scratch.baseBranch },
    rec,
    o.account
  )
  if (!ids) {
    return
  }
  const finished = await waitForTerminal(h, ids.attemptId, o, rec)
  if (!finished) {
    return
  }
  rec.check('worker failed in Orca Cloud', finished.state === 'failed', finished.state)
  rec.check(
    'SC phase is failed, not waiting_host',
    delegationPhase(finished) === 'failed',
    delegationPhase(finished)
  )
  rec.check('failure has a code', !!finished.failure?.code, finished.failure)
  const settled = await waitForSettled(h, ids, o, rec)
  rec.check('Task failed', settled?.task?.status === 'failed', settled?.task)
  rec.check('one worker_done mail', settled?.workerDoneMails === 1, settled?.workerDoneMails)
  const state = settled?.delegation?.attempt_state
  rec.check('local record shows failed, not waiting_host', state === 'failed', state)
}

/** Records a scratch commit's refs before anything else happens, for `cleanup-branches`. */
async function made(rec: L12Recorder, scratch: Promise<L12Scratch>): Promise<L12Scratch> {
  const done = await scratch
  rec.evidence.scratchRefs.push(...done.refs)
  rec.record('scratch refs', done.refs)
  return done
}

type Ids = { dispatchId: string; taskId: string; attemptId: string }

async function startAccepted(
  h: L12Harness,
  input: L12StartInput,
  rec: L12Recorder,
  account: string
): Promise<Ids | null> {
  const started = await h.start(input)
  rec.record('receipt', started)
  if (!rec.check('start accepted', started.ok, started.ok ? undefined : started.message)) {
    return null
  }
  const r = started.ok ? started.receipt : {}
  rec.check('receipt is durable', recordOf(r.receipt).durable === true, r.receipt)
  rec.check('placement orca-cloud', r.placement === 'orca-cloud', r.placement)
  rec.check('phase provisioning', r.phase === 'provisioning', r.phase)
  const repo = recordOf(r.input).repo
  rec.check(`input repository is ${L12_SCRATCH.fullName}`, repo === L12_SCRATCH.fullName, repo)
  const { dispatchId, taskId, attemptId } = r
  const named = [dispatchId, taskId, attemptId].every((v) => typeof v === 'string' && v.length > 0)
  if (
    !rec.check('receipt names dispatch, task and attempt', named, {
      dispatchId,
      taskId,
      attemptId
    }) ||
    typeof dispatchId !== 'string' ||
    typeof taskId !== 'string' ||
    typeof attemptId !== 'string'
  ) {
    return null
  }
  const ids: Ids = { dispatchId, taskId, attemptId }
  rec.evidence.attempts.push(ids.attemptId)
  rec.changed()
  const row = (await h.localRows(ids)).delegation
  rec.check('started under the configured account', row?.account === account, row?.account)
  return ids
}

async function snapshot(h: L12Harness, attemptId: string, rec: L12Recorder, step: string) {
  const answer = await h.scGet(attemptId)
  rec.record(step, answer)
  return answer.found ? answer.attempt : null
}

async function waitForTerminal(h: L12Harness, attemptId: string, o: L12Options, rec: L12Recorder) {
  const deadline = h.now() + o.workerTimeoutMs
  let last: string | null = null
  for (;;) {
    const answer = await h.scGet(attemptId)
    const state = answer.found ? answer.attempt.state : `http_${answer.status}`
    if (state !== last) {
      // One snapshot per state change keeps the evidence short.
      rec.record(`SC GET (${state})`, answer)
      last = state
    }
    if (answer.found && TERMINAL.has(answer.attempt.state)) {
      return answer.attempt
    }
    if (h.now() >= deadline) {
      rec.check('worker finished in time', false, state)
      return null
    }
    await h.sleep(o.pollMs)
  }
}

async function waitForSettled(
  h: L12Harness,
  ids: Ids,
  o: L12Options,
  rec: L12Recorder
): Promise<L12LocalRows | null> {
  const deadline = h.now() + o.settleTimeoutMs
  for (;;) {
    const rows = await h.localRows(ids)
    const d = rows.delegation
    if (d?.state === 'settled' && d.consume_owed === 0) {
      rec.record('local rows settled', rows)
      return rows
    }
    if (h.now() >= deadline) {
      rec.record('local rows (not settled)', rows)
      rec.check('settled here in time', false, d?.state)
      return null
    }
    await h.sleep(o.pollMs)
  }
}
