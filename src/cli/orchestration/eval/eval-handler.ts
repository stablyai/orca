import { visit } from 'jsonc-parser'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import { decodeInputText } from '../../arguments/flag-or-stdin-payload'
import { getRequiredStringFlag } from '../../arguments/flags'
import type { CommandHandler, HandlerContext } from '../../dispatch/dispatch'
import { rejectNonlocalSelectionFlags } from '../../dispatch/remote-selection-flag-rejection'
import { writeStdoutLine } from '../../output/stdout-line'
import { RuntimeClientError } from '../../runtime/connection/types'
import { formatFieldPairs, reportOrchestrationFailure } from '../agent-view'
import { replayEval, type EvalEvidence, type EvalScore } from './eval-replay'

type Report = ReturnType<typeof replayEval>

async function readJson({ cwd, flags }: HandlerContext, flag: string): Promise<unknown> {
  const path = resolveCallerFilePath(getRequiredStringFlag(flags, flag), cwd)
  const { buffer } = await readNodeFileWithinLimit(path, 1024 * 1024, {
    regularFileOnly: true
  }).catch((error: unknown) => {
    const reason =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'expected a regular file up to 1 MiB'
    throw new RuntimeClientError('invalid_argument', `Cannot read --${flag}: ${reason}`)
  })
  const text = decodeInputText(buffer, `--${flag}`)
  if (text.includes('\ufffd')) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid encoding or unescaped replacement character in --${flag}`
    )
  }
  try {
    // JSON.parse alone silently takes the last duplicate key and rounds decimal inputs.
    const value: unknown = JSON.parse(text)
    const objects: Set<string>[] = []
    visit(text, {
      onObjectBegin() {
        objects.push(new Set())
      },
      onObjectEnd() {
        objects.pop()
      },
      onObjectProperty(key) {
        const keys = objects.at(-1)
        if (!keys || keys.has(key)) {
          throw new RuntimeClientError('invalid_argument', `Duplicate property in --${flag}`)
        }
        keys.add(key)
      },
      onLiteralValue(token, start, length) {
        if (typeof token === 'number' && !/^-?\d+$/.test(text.slice(start, start + length))) {
          throw new RuntimeClientError('invalid_argument', `Use integer literals in --${flag}`)
        }
      }
    })
    return value
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    throw new RuntimeClientError('invalid_argument', `Invalid JSON in --${flag}`)
  }
}

function escapeDisplayControls(text: string): string {
  return text.replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

function formatScore({ summary, heldOut, ...source }: EvalScore): string {
  const hidden = heldOut.total ? ` heldOut=${heldOut.passed}/${heldOut.total}` : ''
  return [
    formatFieldPairs(source),
    `passed=${summary.passed}/${summary.total} failed=${summary.failed} missing=${summary.missing} error=${summary.error}${hidden}`
  ].join('\n')
}

function evidence({ verdict, actual, error }: EvalEvidence, prefix = ''): string {
  const status = `${prefix}verdict=${verdict}`
  if (error !== undefined) {
    return `${status} ${prefix}error=${JSON.stringify(error)}`
  }
  return actual === undefined ? status : `${status} ${prefix}actual=${JSON.stringify(actual)}`
}

function formatReport({ cases, baseline, changes, ...current }: Report, full: boolean): string {
  const lines = [formatScore(current)]
  if (baseline && changes) {
    lines.push(`baseline ${formatScore(baseline)}`, formatFieldPairs(changes))
  }
  for (const row of cases) {
    const line = [
      row.id,
      row.heldOut ? '[held out]' : '',
      full ? `input=${JSON.stringify(row.input)}` : '',
      `expected=${JSON.stringify(row.expected)}`,
      evidence(row),
      row.baseline ? evidence(row.baseline, 'baseline.') : ''
    ]
    lines.push(escapeTerminalControlCharacters(line.filter(Boolean).join(' '), true))
  }
  return lines.join('\n')
}

export const EVAL_HANDLERS: Record<string, CommandHandler> = {
  'orchestration eval': async (ctx) => {
    rejectNonlocalSelectionFlags(
      ctx.flags,
      'orca orchestration eval. Run it beside the local files.'
    )
    if (process.env.ORCA_CLI_CWD) {
      throw new RuntimeClientError(
        'invalid_environment',
        'Run eval directly on the machine holding the files, outside the forwarded shell.'
      )
    }
    const { flags } = ctx
    const target = ['run', 'task-id', 'dispatch-id'].some((flag) => flags.has(flag))
      ? {
          runId: getRequiredStringFlag(flags, 'run'),
          taskId: getRequiredStringFlag(flags, 'task-id'),
          dispatchId: getRequiredStringFlag(flags, 'dispatch-id')
        }
      : undefined
    const allowCrossTask = flags.has('allow-cross-task')
    if (allowCrossTask && (!flags.has('baseline') || flags.get('allow-cross-task') !== true)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use --allow-cross-task without a value and with --baseline'
      )
    }
    const report = replayEval(
      await readJson(ctx, 'suite'),
      await readJson(ctx, 'observations'),
      flags.has('baseline') ? await readJson(ctx, 'baseline') : undefined,
      { target, allowCrossTask }
    )
    const ok = report.acceptance === 'passed'
    const full = ctx.flags.has('full')
    if (ctx.json) {
      const result = full
        ? report
        : { ...report, cases: report.cases.map((row) => ({ ...row, input: undefined })) }
      writeStdoutLine(
        escapeDisplayControls(JSON.stringify({ ok, result }, null, full ? 2 : undefined))
      )
    } else {
      writeStdoutLine(escapeDisplayControls(formatReport(report, full)))
    }
    if (!ok) {
      reportOrchestrationFailure({
        code: `eval_${report.acceptance}`,
        message: `${report.summary.passed}/${report.summary.total} cases passed.`,
        exitCode: 2
      })
    }
  }
}
