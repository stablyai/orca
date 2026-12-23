import { z } from 'zod'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  BLIND_REVIEW_INSTRUCTIONS,
  BLIND_REVIEW_BYTES,
  type ReviewAnswer
} from '../../../../shared/rpc-contract/agent-blind-review-params'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { withClaudeConfigDirEnv } from '../../../claude/structured/launch/claude-config-dir-pin'
import { resolveClaudeStructuredInvocation } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { runAgentModelCatalogListing } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { claudeListingDeps } from '../model-catalog/structured-agent-model-catalog-discovery'
import { reviewEnvironment, reviewHostEnvironment } from './review-environment'
import type { ReviewLaunch } from './run-native-review'

const isolationArgs = [
  '--safe-mode',
  '--setting-sources',
  '',
  '--no-session-persistence',
  '--system-prompt-snapshot',
  'off',
  '--disable-slash-commands',
  '--strict-mcp-config',
  '--tools',
  ''
]

export async function resolveClaudeReviewProgram(
  launch: Pick<ReviewLaunch, 'deps' | 'environment' | 'cwd' | 'home' | 'signal'>
) {
  const { cwd, home, signal } = launch
  const program = await waitForPromiseWithSignal(
    resolveClaudeStructuredInvocation(
      {
        ...claudeListingDeps(launch),
        resolveInheritedEnv: () => reviewHostEnvironment(launch),
        signal
      },
      (base) => withClaudeConfigDirEnv(base, home)
    ),
    signal
  )
  if (program.prefixArgs.length) {
    throw new Error('Unexpected Claude launch options.')
  }
  const inheritedEnv = {
    ...reviewEnvironment('claude', program.env, cwd),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1'
  }
  return { command: program.command, inheritedEnv }
}

export async function reviewWithClaude(launch: ReviewLaunch): Promise<ReviewAnswer> {
  const { cwd, model, effort, signal, content } = launch
  const { command, inheritedEnv } = await resolveClaudeReviewProgram(launch)
  signal.throwIfAborted()
  const run = (args: string[], stdin?: string) =>
    runAgentModelCatalogListing(
      {
        command,
        cwd,
        args,
        stdin
      },
      {
        site: 'claude-blind-review',
        inheritedEnv,
        signal,
        timeoutMs: null,
        maxOutputBytes: 4 * BLIND_REVIEW_BYTES
      }
    )

  // Old clients must never receive the handoff. Safe mode keeps the selected
  // account's login available, including the platform Keychain.
  const args = [
    '--print',
    ...isolationArgs,
    '--output-format',
    'stream-json',
    '--verbose',
    '--system-prompt',
    BLIND_REVIEW_INSTRUCTIONS,
    '--model',
    model,
    ...(effort ? ['--effort', effort] : [])
  ]
  const help = await run(['--safe-mode', '--help'])
  const supported = new Set(help.match(/--[a-z][a-z-]*/g))
  if (args.some((arg) => arg.startsWith('--') && !supported.has(arg))) {
    throw new Error('Claude lacks required review flags.')
  }
  signal.throwIfAborted()
  return readClaudeReport(await run(args, content), model)
}

const invalidate = lazyZodSchema(() =>
  z.object({ type: z.literal('system'), subtype: z.literal('ui_invalidate') })
)
const init = lazyZodSchema(() =>
  z.object({
    type: z.literal('system'),
    subtype: z.literal('init'),
    model: z.string(),
    tools: z.tuple([]),
    mcp_servers: z.tuple([]),
    skills: z.tuple([])
  })
)
const assistant = lazyZodSchema(() =>
  z.object({
    type: z.literal('assistant'),
    message: z.object({
      model: z.string(),
      role: z.literal('assistant'),
      content: z.array(
        z.union([
          z.object({ type: z.literal('text'), text: z.string() }),
          z.object({ type: z.enum(['thinking', 'redacted_thinking']) })
        ])
      )
    })
  })
)
const result = lazyZodSchema(() =>
  z.object({
    type: z.literal('result'),
    subtype: z.literal('success'),
    is_error: z.literal(false),
    num_turns: z.literal(1),
    stop_reason: z.literal('end_turn'),
    result: z.string().regex(/\S/)
  })
)

function claudeReportsModel(requested: string, reported: string): boolean {
  if (requested === reported) {
    return true
  }
  return (
    /^(opus|sonnet|haiku)$/.test(requested) &&
    /^claude-(opus|sonnet|haiku)-\d+(?:-\d+)*$/.test(reported) &&
    reported.startsWith(`claude-${requested}-`)
  )
}

export function readClaudeReport(stdout: string, model: string): ReviewAnswer {
  const records = stdout
    .trim()
    .split(/\r?\n/)
    .map((line): unknown => JSON.parse(line))
  const events = records.filter((event) => !invalidate.safeParse(event).success)
  const requested = model.replace(/\[1m\]$/, '')
  const started = init.parse(events.shift()).model.replace(/\[1m\]$/, '')
  if (!claudeReportsModel(requested, started)) {
    throw new Error('Unexpected Claude model.')
  }
  const report = result.parse(events.pop()).result
  let final: string | undefined
  let confirmed: string | undefined
  for (const record of events) {
    const message = assistant.parse(record).message
    const reported = message.model.replace(/\[1m\]$/, '')
    if (
      reported.length > 256 ||
      !claudeReportsModel(started, reported) ||
      (confirmed && reported !== confirmed)
    ) {
      throw new Error('Claude switched models.')
    }
    confirmed = reported
    for (const block of message.content) {
      if (block.type === 'text') {
        if (final !== undefined) {
          throw new Error('Unexpected extra report.')
        }
        final = block.text
      }
    }
  }
  if (!confirmed || final !== report) {
    throw new Error('Incomplete Claude report.')
  }
  return { model: confirmed, report }
}
