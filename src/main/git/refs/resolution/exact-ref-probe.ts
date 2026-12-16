import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'

export type ExactRefProbeExecOptions = {
  maxBuffer?: number
  timeoutMs?: number
}

export type ExactRefProbeExec = (
  argv: string[],
  options?: ExactRefProbeExecOptions
) => Promise<{ stdout: string }>

export type ExactRefProbeSetResult = {
  presentRefs: string[]
  absentRefs: string[]
  unknownRefs: string[]
}

type ExactRefPresence = 'present' | 'absent' | 'unknown'

const EXACT_REF_PROBE_CONCURRENCY = 8
// SHA-1 and SHA-256 repositories both report a full object id here.
const OBJECT_ID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

function commandOptions(options: ExactRefProbeExecOptions): ExactRefProbeExecOptions | undefined {
  if (options.maxBuffer === undefined && options.timeoutMs === undefined) {
    return undefined
  }
  return { ...options }
}

async function probeExactRef(
  runGit: ExactRefProbeExec,
  ref: string,
  options: ExactRefProbeExecOptions
): Promise<ExactRefPresence> {
  if (!isSafeGitRefName(ref)) {
    return 'unknown'
  }
  try {
    const argv = ['show-ref', '--verify', '--quiet', '--', ref]
    const forwardedOptions = commandOptions(options)
    await (forwardedOptions ? runGit(argv, forwardedOptions) : runGit(argv))
    return 'present'
  } catch (error) {
    return isShowRefNoMatchError(error) ? 'absent' : 'unknown'
  }
}

/** Probe full ref names with bounded subprocess concurrency and exact lookups. */
export async function probeExactRefs(
  runGit: ExactRefProbeExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<ExactRefProbeSetResult> {
  const uniqueRefs = [...new Set(refs)]
  const states: (ExactRefPresence | undefined)[] = Array.from(
    { length: uniqueRefs.length },
    () => undefined
  )
  let nextIndex = 0

  async function probeNext(): Promise<void> {
    while (true) {
      const index = nextIndex++
      if (index >= uniqueRefs.length) {
        return
      }
      const ref = uniqueRefs[index]
      states[index] = await probeExactRef(runGit, ref, options)
    }
  }

  const workerCount = Math.min(EXACT_REF_PROBE_CONCURRENCY, uniqueRefs.length)
  await Promise.all(Array.from({ length: workerCount }, () => probeNext()))
  for (let index = 0; index < states.length; index += 1) {
    states[index] ??= 'unknown'
  }
  return {
    presentRefs: uniqueRefs.filter((_, index) => states[index] === 'present'),
    absentRefs: uniqueRefs.filter((_, index) => states[index] === 'absent'),
    unknownRefs: uniqueRefs.filter((_, index) => states[index] === 'unknown')
  }
}

/** Answer every candidate from one stdin-free child; any failure falls back to per-ref probes. */
export async function probeExactRefsViaForEachRef(
  runGit: ExactRefProbeExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<ExactRefProbeSetResult> {
  const uniqueRefs = [...new Set(refs)]
  const safeRefs = uniqueRefs.filter((ref) => isSafeGitRefName(ref))
  if (safeRefs.length === 0) {
    return probeExactRefs(runGit, uniqueRefs, options)
  }
  let stdout: string
  try {
    const argv = ['for-each-ref', '--format=%(refname)', '--', ...safeRefs]
    const forwardedOptions = commandOptions(options)
    ;({ stdout } = await (forwardedOptions ? runGit(argv, forwardedOptions) : runGit(argv)))
  } catch {
    return probeExactRefs(runGit, uniqueRefs, options)
  }
  // Patterns also match descendants (refs/x/main/sub), so only exact lines count.
  const listed = new Set(stdout.split('\n').map((line) => line.trim()))
  const safe = new Set(safeRefs)
  return {
    presentRefs: safeRefs.filter((ref) => listed.has(ref)),
    absentRefs: safeRefs.filter((ref) => !listed.has(ref)),
    unknownRefs: uniqueRefs.filter((ref) => !safe.has(ref))
  }
}

/** Stop scheduling exact lookups once any requested ref is present, preserving input-order precedence. */
export async function probeFirstExactRef(
  runGit: ExactRefProbeExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<{ foundRef: string | null; unknown: boolean }> {
  const uniqueRefs = [...new Set(refs)]
  let nextIndex = 0
  let foundIndex = uniqueRefs.length
  let unknown = false

  async function probeNext(): Promise<void> {
    while (nextIndex < foundIndex) {
      const index = nextIndex++
      if (index >= foundIndex) {
        return
      }
      const ref = uniqueRefs[index]
      const state = await probeExactRef(runGit, ref, options)
      if (state === 'present' && index < foundIndex) {
        foundIndex = index
      }
      unknown ||= state === 'unknown'
    }
  }

  const workerCount = Math.min(EXACT_REF_PROBE_CONCURRENCY, uniqueRefs.length)
  await Promise.all(Array.from({ length: workerCount }, () => probeNext()))
  return { foundRef: foundIndex < uniqueRefs.length ? uniqueRefs[foundIndex] : null, unknown }
}

/** Stop scheduling exact lookups once any requested ref is present. */
export async function probeAnyExactRef(
  runGit: ExactRefProbeExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<{ found: boolean; unknown: boolean }> {
  const result = await probeFirstExactRef(runGit, refs, options)
  return { found: result.foundRef !== null, unknown: result.unknown }
}

/** Runs Git with a stdin payload. Only hosts that can feed a child's stdin supply one. */
export type ExactRefProbeStdinExec = (
  argv: string[],
  options: ExactRefProbeExecOptions & { stdin: string }
) => Promise<{ stdout: string }>

/** Batch exact probes in one child; missing refs remain data rather than aborting the batch. */
export async function probeFirstExactRefBatched(
  runGit: ExactRefProbeStdinExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<{ foundRef: string | null; unknown: boolean }> {
  const uniqueRefs = [...new Set(refs)]
  const safeRefs = uniqueRefs.filter((ref) => isSafeGitRefName(ref))
  if (safeRefs.length === 0) {
    return { foundRef: null, unknown: uniqueRefs.length > 0 }
  }
  let stdout: string
  try {
    ;({ stdout } = await runGit(['cat-file', '--batch-check'], {
      ...options,
      stdin: `${safeRefs.join('\n')}\n`
    }))
  } catch {
    return { foundRef: null, unknown: true }
  }
  // Trim CRLF so carriage returns cannot become part of the type.
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  // One line per input, in order; a short read means the batch never answered for the rest.
  if (lines.length !== safeRefs.length) {
    return { foundRef: null, unknown: true }
  }
  let unknown = safeRefs.length !== uniqueRefs.length
  for (let index = 0; index < lines.length; index += 1) {
    const [head, type] = lines[index].split(' ')
    if (OBJECT_ID_PATTERN.test(head) && type !== undefined && type !== 'missing') {
      return { foundRef: safeRefs[index], unknown: false }
    }
    if (type !== 'missing') {
      // `ambiguous`, or a spelling this Git reports differently; neither proves absence.
      unknown = true
    }
  }
  return { foundRef: null, unknown }
}

/** Batch exact probes in one child; missing refs remain data rather than aborting the batch. */
export async function probeAnyExactRefBatched(
  runGit: ExactRefProbeStdinExec,
  refs: readonly string[],
  options: ExactRefProbeExecOptions = {}
): Promise<{ found: boolean; unknown: boolean }> {
  const result = await probeFirstExactRefBatched(runGit, refs, options)
  return { found: result.foundRef !== null, unknown: result.unknown }
}
