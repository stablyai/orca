import { createHash } from 'node:crypto'
import {
  projectTraceLinks,
  RunTrace,
  type RunTraceAttempt as Attempt
} from '#shared/orchestration/orchestration-run-trace'
import { getRequiredStringFlag } from '../../arguments/flags'
import type { HandlerContext } from '../../dispatch/dispatch'
import { RuntimeClientError } from '../../runtime/connection/types'

function attribute(key: string, stringValue: string) {
  return { key, value: { stringValue } }
}

function link(traceId: string, spanId: string, kind: 'retry' | 'started_by' | 'follow_up') {
  return { traceId, spanId, attributes: [attribute('orca.link.kind', kind)] }
}

function otlpId(key: string, length: number): string {
  return createHash('sha256').update(`orca:${key}`).digest('hex').slice(0, length)
}

// Runs have no terminal state. Parent spans cover only the attempts we can observe.
function windowOf(attempts: Attempt[]) {
  const start = Math.min(...attempts.map((row) => row.startMs))
  const end = Math.max(...attempts.map((row) => row.endMs))
  return { startTimeUnixNano: `${start}000000`, endTimeUnixNano: `${end}000000` }
}

export function encodeRunTrace(runId: string, input: unknown) {
  const parsed = RunTrace.safeParse(input)
  if (!parsed.success || parsed.data.runId !== runId) {
    throw new RuntimeClientError('invalid_response', 'Invalid Run trace. No trace was exported.')
  }
  const { attempts, remote, remoteHeld, removed, incomplete, active } = projectTraceLinks(
    parsed.data
  )
  const traceId = otlpId(runId, 32)
  const spanId = (id: string) => otlpId(`${runId}:${id}`, 16)
  const rootId = spanId(runId)
  const tasks = new Map<string, Attempt[]>()
  for (const row of attempts) {
    const group = tasks.get(row.taskId)
    if (group) {
      group.push(row)
    } else {
      tasks.set(row.taskId, [row])
    }
  }
  const children = [...tasks].flatMap(([taskId, group]) => {
    if (group.some((row) => row.taskStatus !== group[0].taskStatus)) {
      throw new RuntimeClientError('invalid_response', 'Inconsistent Task status.')
    }
    const task = {
      traceId,
      spanId: spanId(taskId),
      parentSpanId: rootId,
      name: 'orca.task',
      kind: 1,
      ...windowOf(group),
      attributes: [attribute('orca.task.status', group[0].taskStatus)]
    }
    const dispatches = group.map((row) => {
      const attributes = [
        attribute('orca.dispatch.status', row.dispatchStatus),
        attribute('orca.worker.state', row.workerState)
      ]
      const links: ReturnType<typeof link>[] = []
      for (const [kind, target] of [
        ['retry', row.retryOf],
        ['started_by', row.creator],
        ['follow_up', row.followUpOf]
      ] as const) {
        if (target) {
          links.push(link(traceId, spanId(target), kind))
        }
      }
      return {
        traceId,
        spanId: spanId(row.dispatchId),
        parentSpanId: task.spanId,
        name: 'orca.dispatch',
        kind: 1,
        ...windowOf([row]),
        status: {
          code: row.dispatchStatus === 'completed' ? Number(row.workerState === 'succeeded') : 2
        },
        attributes,
        links
      }
    })
    return [task, ...dispatches]
  })
  const root = {
    traceId,
    spanId: rootId,
    name: 'orca.run',
    kind: 1,
    ...windowOf(attempts),
    attributes: [
      { key: 'orca.run.has_active_dispatches', value: { boolValue: active } },
      { key: 'orca.run.history_incomplete', value: { boolValue: incomplete } },
      { key: 'orca.task.authorship_available', value: { boolValue: false } },
      ...(removed
        ? [{ key: 'orca.run.removed_work_may_be_active', value: { boolValue: true } }]
        : []),
      ...(remoteHeld ? [{ key: 'orca.run.has_remote_holds', value: { boolValue: true } }] : []),
      ...(remote ? [{ key: 'orca.run.remote_work_unverified', value: { boolValue: true } }] : [])
    ]
  }
  return {
    resourceSpans: [
      {
        resource: { attributes: [attribute('service.name', 'orca')] },
        scopeSpans: [{ scope: { name: 'orca.orchestration' }, spans: [root, ...children] }]
      }
    ]
  }
}

export async function printRunTrace({ flags, client }: Pick<HandlerContext, 'flags' | 'client'>) {
  const id = getRequiredStringFlag(flags, 'id')
  const { result } = await client.call<{ trace?: unknown } | null>('orchestration.runShow', {
    id,
    trace: true
  })
  if (result?.trace === undefined) {
    throw new RuntimeClientError(
      'unsupported_capability',
      'Update the connected Orca runtime to export a Run trace.'
    )
  }
  console.log(JSON.stringify(encodeRunTrace(id, result.trace)))
}
