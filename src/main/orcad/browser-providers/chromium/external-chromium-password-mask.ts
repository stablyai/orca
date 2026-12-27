import {
  agentBrowserEvalCommand,
  parseAgentBrowserTabs,
  type AgentBrowserStep,
  type AgentBrowserTab,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import {
  ANY_BULLET,
  HAS_FILLED_CUSTOM_ROLE_PASSWORD_SCRIPT,
  applySnapshotPasswordMaskToLines,
  collectSnapshotPasswordCandidates
} from './external-chromium-snapshot-line-mask'
import { runExternalChromiumWithinBudget } from './external-chromium-command-budget'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const MAX_REF_CHECKS = 128
const PASSWORD_PROBE_TIMEOUT_MS = 2_000
const EMPTY_REFS = new Set<string>()

type SnapshotMaskSession = Pick<ExternalChromiumBrowserSession, 'runSteps'>

export type ExternalChromiumSnapshotPayload =
  | string
  | { kind: string; [key: string]: unknown }
  | undefined

type SnapshotMaskOptions = {
  expectedTab?: AgentBrowserTab
  unifiedDiff?: boolean
  failClosedAll?: boolean
  deadline: number
}

function readAttrValue(result: unknown): string {
  return typeof result === 'string'
    ? result
    : isPlainRecord(result) && typeof result.value === 'string'
      ? result.value
      : ''
}

function tabStillMatches(
  expectedTab: AgentBrowserTab,
  step: AgentBrowserStep | undefined
): boolean {
  if (!step?.success) {
    return false
  }
  try {
    const after = parseAgentBrowserTabs(step.result).find((t) => t.tabId === expectedTab.tabId)
    return Boolean(
      after && after.targetId === expectedTab.targetId && after.url === expectedTab.url
    )
  } catch {
    return false
  }
}

async function resolvePasswordMaskTargets(
  session: SnapshotMaskSession,
  refsToCheck: readonly string[],
  checkReflessNonInput: boolean,
  expectedTab: AgentBrowserTab | undefined,
  deadline: number
): Promise<{
  passwordRefs: Set<string>
  unverifiedRefs: Set<string>
  maskReflessNonInput: boolean
}> {
  const passwordRefs = new Set<string>()
  const unverifiedRefs = new Set<string>()
  const batchRefs = refsToCheck.slice(0, MAX_REF_CHECKS)
  for (let i = MAX_REF_CHECKS; i < refsToCheck.length; i += 1) {
    unverifiedRefs.add(refsToCheck[i])
  }
  const commands: string[][] = batchRefs.map((ref) => ['get', 'attr', `@${ref}`, 'type'])
  const reflessStepIndex = checkReflessNonInput ? commands.length : -1
  if (checkReflessNonInput) {
    commands.push(agentBrowserEvalCommand(HAS_FILLED_CUSTOM_ROLE_PASSWORD_SCRIPT))
  }
  const tabStepIndex = expectedTab && commands.length > 0 ? commands.length : -1
  if (tabStepIndex !== -1) {
    commands.push(['tab'])
  }
  if (commands.length === 0) {
    return { passwordRefs, unverifiedRefs, maskReflessNonInput: false }
  }
  const failClosed = () => {
    for (const ref of batchRefs) {
      unverifiedRefs.add(ref)
    }
    return { passwordRefs, unverifiedRefs, maskReflessNonInput: checkReflessNonInput }
  }
  let steps: AgentBrowserStep[]
  try {
    steps = await runExternalChromiumWithinBudget(
      deadline,
      'Password classification probe',
      (budget) => session.runSteps(commands, budget)
    )
  } catch {
    return failClosed()
  }
  if (tabStepIndex !== -1 && expectedTab && !tabStillMatches(expectedTab, steps[tabStepIndex])) {
    return failClosed()
  }
  for (let i = 0; i < batchRefs.length; i += 1) {
    const step = steps[i]
    if (!step?.success) {
      unverifiedRefs.add(batchRefs[i])
    } else if (readAttrValue(step.result).toLowerCase() === 'password') {
      passwordRefs.add(batchRefs[i])
    }
  }
  const reflessStep = reflessStepIndex === -1 ? undefined : steps[reflessStepIndex]
  const reflessResult = isPlainRecord(reflessStep?.result)
    ? reflessStep.result.result
    : reflessStep?.result
  const maskReflessNonInput =
    checkReflessNonInput && (!reflessStep?.success || reflessResult !== false)
  return { passwordRefs, unverifiedRefs, maskReflessNonInput }
}

async function maskSnapshotLines(
  session: SnapshotMaskSession,
  lines: readonly string[],
  options: SnapshotMaskOptions
): Promise<string[] | null> {
  const { hasAnyCandidate, hasReflessNonInput, refsToCheck } = collectSnapshotPasswordCandidates(
    lines,
    { unifiedDiff: options.unifiedDiff }
  )
  if (!hasAnyCandidate) {
    return null
  }
  if (options.failClosedAll) {
    return applySnapshotPasswordMaskToLines(lines, EMPTY_REFS, EMPTY_REFS, true, {
      unifiedDiff: options.unifiedDiff,
      failClosedAll: true
    })
  }
  const { passwordRefs, unverifiedRefs, maskReflessNonInput } = await resolvePasswordMaskTargets(
    session,
    refsToCheck,
    hasReflessNonInput,
    options.expectedTab,
    options.deadline
  )
  return applySnapshotPasswordMaskToLines(
    lines,
    passwordRefs,
    unverifiedRefs,
    maskReflessNonInput,
    {
      unifiedDiff: options.unifiedDiff
    }
  )
}

async function maskSnapshotText(
  session: SnapshotMaskSession,
  text: string,
  maskOpts: SnapshotMaskOptions
): Promise<string> {
  if (!ANY_BULLET.test(text)) {
    return text
  }
  const masked = await maskSnapshotLines(session, text.split('\n'), maskOpts)
  return masked ? masked.join('\n') : text
}

async function maskSnapshotPayload(
  session: SnapshotMaskSession,
  snapshot: ExternalChromiumSnapshotPayload,
  maskOpts: SnapshotMaskOptions
): Promise<ExternalChromiumSnapshotPayload> {
  if (typeof snapshot === 'string') {
    return maskSnapshotText(session, snapshot, maskOpts)
  }
  if (!isPlainRecord(snapshot)) {
    return snapshot
  }
  if (snapshot.kind === 'full' && typeof snapshot.tree === 'string') {
    const tree = await maskSnapshotText(session, snapshot.tree, maskOpts)
    return tree !== snapshot.tree ? { ...snapshot, tree } : snapshot
  }
  if (
    snapshot.kind === 'delta' &&
    isPlainRecord(snapshot.treeChange) &&
    Array.isArray(snapshot.treeChange.lines)
  ) {
    const rawLines = snapshot.treeChange.lines
    const stringLines = rawLines.filter((line): line is string => typeof line === 'string')
    if (stringLines.length !== rawLines.length || !stringLines.some((l) => ANY_BULLET.test(l))) {
      return snapshot
    }
    const masked = await maskSnapshotLines(session, stringLines, maskOpts)
    return masked
      ? { ...snapshot, treeChange: { ...snapshot.treeChange, lines: masked } }
      : snapshot
  }
  return snapshot
}

/** Masks filled password lengths in external-Chromium snapshots without altering normal textboxes. */
export async function maskExternalChromiumSnapshotPasswords(
  session: SnapshotMaskSession,
  snapshot: ExternalChromiumSnapshotPayload,
  expectedTab?: AgentBrowserTab,
  options?: { unifiedDiff?: boolean; failClosedAll?: boolean }
): Promise<ExternalChromiumSnapshotPayload> {
  return maskSnapshotPayload(session, snapshot, {
    expectedTab,
    unifiedDiff: options?.unifiedDiff,
    failClosedAll: options?.failClosedAll,
    deadline: Date.now() + PASSWORD_PROBE_TIMEOUT_MS
  })
}

async function maskExecPayloadRecord(
  session: SnapshotMaskSession,
  record: Record<string, unknown>,
  failClosedAll: boolean,
  deadline: number
): Promise<Record<string, unknown>> {
  let next = record
  if (
    typeof record.snapshot === 'string' ||
    (isPlainRecord(record.snapshot) && typeof record.snapshot.kind === 'string')
  ) {
    const payload: ExternalChromiumSnapshotPayload =
      typeof record.snapshot === 'string'
        ? record.snapshot
        : { ...record.snapshot, kind: String(record.snapshot.kind) }
    const masked = await maskSnapshotPayload(session, payload, { failClosedAll, deadline })
    if (masked !== payload) {
      next = { ...next, snapshot: masked }
    }
  }
  if (typeof record.diff === 'string' && ANY_BULLET.test(record.diff)) {
    const maskedDiff = await maskSnapshotPayload(session, record.diff, {
      unifiedDiff: true,
      failClosedAll,
      deadline
    })
    if (typeof maskedDiff === 'string' && maskedDiff !== record.diff) {
      next = { ...next, diff: maskedDiff }
    }
  }
  return next
}

/** Masks password lengths in `browserExec` snapshot, diff-snapshot, and batch replies. */
export async function maskExternalChromiumExecSnapshotResult(
  session: SnapshotMaskSession,
  method: string,
  command: readonly string[],
  result: unknown
): Promise<unknown> {
  if (method !== 'browserExec') {
    return result
  }
  const deadline = Date.now() + PASSWORD_PROBE_TIMEOUT_MS
  if (command[0] === 'batch' && Array.isArray(result)) {
    let changed = false
    const lastIndex = result.length - 1
    const nextSteps: unknown[] = []
    for (let i = 0; i < result.length; i += 1) {
      const step = result[i]
      if (!isPlainRecord(step) || !isPlainRecord(step.result)) {
        nextSteps.push(step)
        continue
      }
      // Only the final batch step still owns live refs; earlier snapshots fail closed with zero probes.
      const maskedResult = await maskExecPayloadRecord(
        session,
        step.result,
        i < lastIndex,
        deadline
      )
      if (maskedResult !== step.result) {
        changed = true
      }
      nextSteps.push(maskedResult !== step.result ? { ...step, result: maskedResult } : step)
    }
    return changed ? nextSteps : result
  }
  if (
    (command[0] === 'snapshot' || (command[0] === 'diff' && command[1] === 'snapshot')) &&
    isPlainRecord(result)
  ) {
    return maskExecPayloadRecord(session, result, false, deadline)
  }
  return result
}
