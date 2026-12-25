import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { HeldAgentPrompt } from './agent-prompt-write-options'
import { agentPromptSettledWithin } from './agent-prompt-submission-verification'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { sanitizeAgentPromptText } from '../../../../shared/agent-launch/startup/agent-prompt-sanitize'

export function guardVibeRetryInput(
  write: (bytes: string) => boolean,
  readRevision?: () => number
) {
  if (!readRevision) {
    return { write, isCurrent: undefined }
  }
  let revision: number | undefined = readRevision()
  const isCurrent = () => revision === readRevision()
  return {
    isCurrent,
    write(bytes: string) {
      const current = isCurrent()
      const written = write(bytes)
      // The writer records its own paste and Enter synchronously, just like a user's keystroke.
      revision = current && written ? readRevision() : undefined
      return written
    }
  }
}

export function isReadyVibeComposer(lines: readonly string[]): boolean {
  const verdict = evaluateAgentStateRules('mistral-vibe', { readScreenLines: () => lines })
  return verdict?.state === 'idle' && verdict.strength === 'strong' && !verdict.requiresQuiet
}

export function vibeComposerHasDraft(lines: readonly string[]): boolean {
  const rows = lines.map((row) => row.trim()).filter(Boolean)
  const bottom = rows.findLastIndex((row) =>
    /^─(?: INSERT )?─{8,}(?: Ctrl\+(?:X navigate|S restore stash) ─)?$/.test(row)
  )
  const top = rows.slice(0, bottom).findLastIndex((row) => /^─+ /.test(row))
  if (top === -1 || bottom <= top + 1 || !/\bctx\s/u.test(rows[bottom + 1] ?? '')) {
    return false
  }
  const input = rows[top + 1]
  return /^>(?:\s|$)/.test(input) && (input.length > 1 || bottom > top + 2)
}

function collapsedVibePasteRange(prompt: string): { min: number; max: number } | null {
  const normalized = sanitizeAgentPromptText(prompt).replace(/\r\n?/g, '\n')
  let length = 0
  let lineFeeds = 0
  for (const char of normalized) {
    length += 1
    if (char === '\n') {
      lineFeeds += 1
    }
  }
  // Vibe 3.x collapses pastes over 1000 scalars or 10 lines. Enter can add a final newline.
  return length >= 1000 || lineFeeds >= 9 ? { min: length, max: length + 2 * lineFeeds + 1 } : null
}

/** Windows Vibe can absorb Enter into its paste burst; match the isolated chip in the live composer. */
function heldVibePasteChip(
  lines: readonly string[],
  cursorLine: string | undefined,
  range: { min: number; max: number }
): string | null {
  const row = cursorLine?.trim()
  const match = row && /^> \[Pasted (\d+) characters\]$/.exec(row)
  if (!match) {
    return null
  }
  const count = Number(match[1])
  if (count < range.min || count > range.max) {
    return null
  }
  const index = lines.findLastIndex((line) => line.trim() === row)
  if (index === -1 || !/^─+ /.test(lines[index - 1]?.trim() ?? '') || isReadyVibeComposer(lines)) {
    return null
  }
  // Apply the same busy/dialog/compaction and footer rules as the empty composer on this frame.
  const composer = lines.with(index, '>')
  return isReadyVibeComposer(composer) ? row : null
}

export async function retryVibePrompt(
  held: HeldAgentPrompt,
  signal: AbortSignal | undefined,
  runtime: Pick<
    Parameters<typeof retryHeldVibePaste>[1],
    'refresh' | 'lines' | 'cursor' | 'submit'
  > & {
    assertGeneration: () => void
    foregroundProcess: () => Promise<Parameters<typeof recognizeAgentProcess>[0]>
  }
): Promise<number> {
  const { prompt, inputStillCurrent, baseline } = held
  if (
    !prompt ||
    !inputStillCurrent ||
    baseline.status === 'working' ||
    baseline.status === 'permission'
  ) {
    return 0
  }
  return retryHeldVibePaste(prompt, {
    ...runtime,
    settled: (ms) => agentPromptSettledWithin(held, ms, signal),
    mayWrite: () => {
      runtime.assertGeneration()
      held.assertWritable?.()
      return inputStillCurrent()
    },
    confirmForeground: async () =>
      recognizeAgentProcess(await runtime.foregroundProcess())?.agent === 'mistral-vibe'
  })
}

export async function retryHeldVibePaste(
  prompt: string,
  runtime: {
    settled: (ms: number) => Promise<boolean>
    refresh: () => Promise<unknown>
    lines: () => readonly string[] | undefined
    cursor: () => string | undefined
    mayWrite: () => boolean
    confirmForeground: () => Promise<boolean>
    submit: () => boolean
  }
): Promise<number> {
  const range = collapsedVibePasteRange(prompt)
  if (!range) {
    return 0
  }
  const deadline = Date.now() + 15_000
  let previous: string | null = null
  while (Date.now() < deadline) {
    if ((await runtime.settled(1000)) || !runtime.mayWrite()) {
      return 0
    }
    await runtime.refresh()
    const lines = runtime.lines() ?? []
    const chip = heldVibePasteChip(lines, runtime.cursor(), range)
    if (chip && chip === previous) {
      if (
        !(await runtime.confirmForeground()) ||
        (await runtime.settled(0)) ||
        !runtime.mayWrite()
      ) {
        return 0
      }
      const latest = heldVibePasteChip(runtime.lines() ?? [], runtime.cursor(), range)
      return latest === chip && runtime.submit() ? 1 : 0
    }
    previous = chip
  }
  return 0
}
