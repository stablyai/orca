import { cleanPromptRewriteOutput } from '#shared/native-chat/input/composer/prompt-rewrite'
import {
  cleanGeneratedText,
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail
} from '../../../shared/source-control/ai/generation/commit-message-agent-output'
import { withMacTailscaleDnsHint } from '../../network/macos-tailscale-dns-diagnostic'
import {
  captureAgentGenerationFailureOutput,
  type AgentGenerationFailureOutput
} from './agent-failure-output'
import type {
  InternalTextGenerationResult,
  TextGenerationOperation
} from '../source-control-text-generation-types'
import { parseOpenCodeGenerationOutput } from '../../../shared/text-generation/output/opencode-generation-output'
import { parseAntigravityGenerationOutput } from '../../../shared/text-generation/output/antigravity-generation-stream'
import {
  findKimiGenerationFailure,
  parseKimiGenerationOutput
} from '../../../shared/text-generation/output/kimi-generation-output'
import { formatKimiGenerationFailure } from './kimi-generation-failure'
import { exitCodeLogValue, operationLogName } from './text-generation-log-fields'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  textGenerationFailure,
  type TextGenerationFailureFields
} from '../../../shared/text-generation/text-generation-failure-copy'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'

// Cursor Auto, directly or behind a custom command, prints its routing notice on stdout before the answer.
function stripCursorRoutingNotice(stdout: string): string {
  return stdout.replace(/^\s*> Auto routed to [^\r\n]+(?:\r?\n|$)/u, '')
}

export function agentHostFailure(label: string): TextGenerationFailureFields {
  return {
    error: agentSessionFailureWords(agentSessionFailureFact('hostFault'), {
      agentName: label,
      surface: 'rejection'
    }).reason
  }
}

// Their stdout is a name or the user's own dictated words, not a diagnostic worth keeping in the error.
const OPERATIONS_WITHOUT_STDOUT_DETAIL: ReadonlySet<TextGenerationOperation> = new Set([
  'branch-name',
  'conversation-name',
  'prompt-rewrite',
  'dictation-cleanup',
  'prompt-suggestion'
])

/** The agent's answer without CLI framing; dictated text keeps the lines and markers Git text drops. */
export function cleanAgentAnswer(raw: string, operation: TextGenerationOperation): string {
  if (operation === 'prompt-rewrite') {
    return cleanPromptRewriteOutput(raw)
  }
  return cleanGeneratedText(raw, operation === 'dictation-cleanup' ? 'prose' : 'git')
}

type AgentCliFailureOptions = {
  includeLocalMacDnsHint?: boolean
  includeStdoutDetail?: boolean
}

export function formatAgentCliFailureMessage(
  label: string,
  stdout: string,
  stderr: string,
  exitCode: number | null,
  options?: AgentCliFailureOptions
): string {
  return agentCliFailure(label, stdout, stderr, exitCode, options).error
}

function agentCliFailure(
  label: string,
  stdout: string,
  stderr: string,
  exitCode: number | null,
  options?: AgentCliFailureOptions
): TextGenerationFailureFields {
  const detail = sanitizeAgentFailureDetail(
    excerptAgentFailureOutput(options?.includeStdoutDetail === false ? '' : stdout, stderr)
  )
  const failure =
    exitCode === null
      ? detail
        ? textGenerationFailure('cliTerminatedWithDetail', { label, detail })
        : textGenerationFailure('cliTerminated', { label })
      : detail
        ? textGenerationFailure('cliFailedWithDetail', {
            label,
            exitCode,
            detail
          })
        : textGenerationFailure('cliFailed', { label, exitCode })
  if (options?.includeLocalMacDnsHint === false) {
    return failure
  }
  const hinted = withMacTailscaleDnsHint(failure.error, detail)
  // The appended DNS hint is English-only, so a hinted message stays uncoded.
  return hinted === failure.error ? failure : { error: hinted }
}

export function userFacingUnsafeWindowsBatchArgs(label: string): TextGenerationFailureFields {
  return textGenerationFailure('windowsBatchUnsafeArguments', { label })
}

const EMPTY_RESULT_FAILURES = {
  'commit-message': ['emptyCommitMessage', 'emptyCommitMessageWithDetail'],
  'pull-request-fields': ['emptyPullRequestDetails', 'emptyPullRequestDetailsWithDetail'],
  'jira-issue-summary': ['emptyJiraSummary', 'emptyJiraSummaryWithDetail']
} as const

const UNCODED_EMPTY_RESULT_NAMES = {
  'branch-name': 'branch name',
  'conversation-name': 'chat name',
  'dictation-cleanup': 'cleanup',
  'prompt-rewrite': 'rewritten prompt',
  'bot-suggestions': 'answer',
  'prompt-suggestion': 'prompt suggestion'
} as const

export function emptyResultFailure(
  operation: TextGenerationOperation,
  label: string,
  detail?: string | null
): TextGenerationFailureFields {
  if (
    operation === 'branch-name' ||
    operation === 'conversation-name' ||
    operation === 'dictation-cleanup' ||
    operation === 'prompt-rewrite' ||
    operation === 'bot-suggestions' ||
    operation === 'prompt-suggestion'
  ) {
    // Background rename failures are stored as English rename errors, outside the coded result path.
    const name = UNCODED_EMPTY_RESULT_NAMES[operation]
    return {
      error: detail
        ? `${label} returned an empty ${name}. CLI output: ${detail}`
        : `${label} returned an empty ${name}.`
    }
  }
  const [plain, withDetail] = EMPTY_RESULT_FAILURES[operation]
  return detail
    ? textGenerationFailure(withDetail, { label, detail })
    : textGenerationFailure(plain, { label })
}

// Streams, label and paths can hold the user's words; logs keep only fixed metadata.
function generatorFailureLogFields(args: {
  code: number | null
  stdout: string
  stderr: string
  operation: TextGenerationOperation
}): { operation: string; exitCode: number | null; stdoutLength: number; stderrLength: number } {
  return {
    operation: operationLogName(args.operation),
    exitCode: exitCodeLogValue(args.code),
    stdoutLength: args.stdout.length,
    stderrLength: args.stderr.length
  }
}

export function finalizeFromAgentOutput(args: {
  code: number | null
  stdout: string
  stderr: string
  label: string
  operation: TextGenerationOperation
  includeLocalMacDnsHint?: boolean
  includeStdoutDetail?: boolean
  outputFormat?: CommitMessagePlan['outputFormat']
}): InternalTextGenerationResult {
  const { code, stdout, stderr, label } = args
  const options = {
    ...args,
    includeStdoutDetail:
      args.includeStdoutDetail ?? !OPERATIONS_WITHOUT_STDOUT_DETAIL.has(args.operation)
  }
  const parsed =
    args.outputFormat === 'opencode-json'
      ? parseOpenCodeGenerationOutput(stdout)
      : args.outputFormat === 'antigravity-stream-json'
        ? parseAntigravityGenerationOutput(stdout)
        : args.outputFormat === 'kimi-stream-json' && code === 0
          ? parseKimiGenerationOutput(stdout)
          : null
  if (code !== 0) {
    console.error('[commit-message] Generator failed:', generatorFailureLogFields(args))
    return {
      success: false,
      ...(args.outputFormat === 'kimi-stream-json'
        ? formatKimiGenerationFailure(findKimiGenerationFailure(stdout), stderr, code, options)
        : agentCliFailure(
            label,
            stdout,
            // Orca's own parse failures (coded) say nothing about why the agent exited.
            parsed && !parsed.ok && parsed.errorCode === undefined ? parsed.error : stderr,
            code,
            options
          )),
      failureOutput: captureFailureOutput(label, code, stdout, stderr)
    }
  }
  if (parsed && !parsed.ok) {
    const reported = sanitizeAgentFailureDetail(parsed.error)
    return {
      success: false,
      ...(parsed.errorCode !== undefined
        ? { error: parsed.error, errorCode: parsed.errorCode }
        : reported !== null
          ? { error: reported }
          : textGenerationFailure('agentReportedError', { label })),
      failureOutput: captureFailureOutput(label, code, stdout, stderr)
    }
  }
  const cleaned = cleanAgentAnswer(parsed?.text ?? stripCursorRoutingNotice(stdout), args.operation)
  if (cleaned) {
    return { success: true, rawOutput: cleaned, agentLabel: label }
  }
  const detail = sanitizeAgentFailureDetail(excerptAgentFailureOutput('', stderr))
  if (detail) {
    console.error(
      '[commit-message] Generator returned no stdout but wrote to stderr:',
      generatorFailureLogFields(args)
    )
  }
  return {
    success: false,
    ...emptyResultFailure(
      args.operation,
      label,
      args.outputFormat !== 'kimi-stream-json' ? detail : null
    ),
    failureOutput: captureFailureOutput(label, code, stdout, stderr)
  }
}

function captureFailureOutput(
  label: string,
  code: number | null,
  stdout: string,
  stderr: string
): AgentGenerationFailureOutput | undefined {
  return captureAgentGenerationFailureOutput(label, code, stdout, stderr) ?? undefined
}
