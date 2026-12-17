import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { DingTalkCalendar, DingTalkCliStatus } from '../../shared/bots/bot-dingtalk'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const Status = lazyZodSchema(() =>
  z
    .object({
      success: z.literal(true),
      authenticated: z.boolean(),
      token_valid: z.boolean().optional(),
      refresh_token_valid: z.boolean().optional(),
      reason: z.string().optional()
    })
    .refine((status) => !status.authenticated || status.token_valid !== undefined, {
      message: 'token_valid is required when authenticated'
    })
)

const CalendarList = lazyZodSchema(() =>
  z.object({
    success: z.literal(true),
    result: z.array(z.object({ calendarId: z.string(), summary: z.string(), type: z.string() }))
  })
)

const AUTH_STATUS_ARGS = ['auth', 'status', '--readonly', '--format', 'json'] as const
const CALENDAR_LIST_ARGS = ['calendar', 'book', 'list', '--format', 'json'] as const

async function runDingTalk(
  args: typeof AUTH_STATUS_ARGS | typeof CALENDAR_LIST_ARGS,
  signal?: AbortSignal
): Promise<{ kind: 'ok'; value: unknown } | { kind: 'missing' | 'failed' }> {
  try {
    const result = await runProcess({
      program: await resolveCliCommandAsync('dws'),
      args,
      cwd: homedir(),
      env: { ...process.env, DWS_NO_UPDATE_CHECK: '1' },
      signal,
      timeoutMs: args === AUTH_STATUS_ARGS ? 5_000 : 15_000,
      maxOutputBytes: 256 * 1024,
      killOnOutputLimit: true
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated || signal?.aborted) {
      return { kind: 'failed' }
    }
    return { kind: 'ok', value: JSON.parse(result.stdout) }
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { kind: missing ? 'missing' : 'failed' }
  }
}

export async function readDingTalkCliStatus(signal?: AbortSignal): Promise<DingTalkCliStatus> {
  const answer = await runDingTalk(AUTH_STATUS_ARGS, signal)
  if (answer.kind !== 'ok') {
    return answer.kind
  }
  const status = Status.safeParse(answer.value).data
  if (!status || status.reason) {
    return 'failed'
  }
  return status.authenticated && (status.token_valid || status.refresh_token_valid)
    ? 'ready'
    : 'signed-out'
}

export async function listDingTalkCalendars(signal?: AbortSignal): Promise<DingTalkCalendar[]> {
  const answer = await runDingTalk(CALENDAR_LIST_ARGS, signal)
  const calendars = answer.kind === 'ok' ? CalendarList.safeParse(answer.value).data : undefined
  if (!calendars) {
    throw new Error('DingTalk calendar lookup failed. Check the DingTalk CLI in Connectors.')
  }
  return calendars.result
}
