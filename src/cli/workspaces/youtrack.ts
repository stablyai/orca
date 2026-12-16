import {
  YOUTRACK_BODY_MAX_CHARS,
  YOUTRACK_ISSUE_PRESETS,
  type YouTrackComment,
  type YouTrackIssue
} from '../../shared/youtrack-types'
import type { CurrentWorktreeContextHints } from '../../shared/current-worktree-context'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { readCommandBody } from '../arguments/command-body-input'
import { buildCurrentWorktreeContext } from '../current-worktree-context'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatYouTrackComment,
  formatYouTrackIssue,
  formatYouTrackIssueList,
  formatYouTrackIssueSaved
} from '../youtrack-format'

const WRITE_TIMEOUT_MS = 60_000

type IssueTarget = { id?: string; current?: CurrentWorktreeContextHints }

function buildIssueTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  remote: boolean
): IssueTarget {
  const id = getOptionalStringFlag(flags, 'id')
  if (flags.get('current') === true) {
    if (id) {
      throw new RuntimeClientError('invalid_argument', 'Use either an issue ID or --current')
    }
    return { current: buildCurrentWorktreeContext(cwd, remote) }
  }
  if (!id) {
    throw new RuntimeClientError('invalid_argument', 'Pass an issue ID or --current')
  }
  return { id }
}

const YOUTRACK_BODY_OPTIONS = {
  maximumCharacters: YOUTRACK_BODY_MAX_CHARS,
  tooLargeCode: 'invalid_argument',
  label: 'YouTrack text'
}

/** "Name=Value" pairs; repeating a name builds a multi-value field. */
function parseFieldFlags(entries: string[]): { name: string; values: string[] }[] {
  const byName = new Map<string, string[]>()
  for (const entry of entries) {
    const separator = entry.indexOf('=')
    if (separator <= 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--field must look like Name=Value: ${entry}`
      )
    }
    const name = entry.slice(0, separator).trim()
    byName.set(name, [...(byName.get(name) ?? []), entry.slice(separator + 1)])
  }
  return [...byName].map(([name, values]) => ({ name, values }))
}

export const YOUTRACK_HANDLERS: Record<string, CommandHandler> = {
  'youtrack issue': async ({ flags, client, cwd, json }) => {
    const response = await client.call<{ issue: YouTrackIssue; comments?: YouTrackComment[] }>(
      'youtrack.issue',
      { ...buildIssueTarget(flags, cwd, client.isRemote), comments: flags.get('comments') === true }
    )
    printResult(response, json, formatYouTrackIssue)
  },
  'youtrack list': async ({ flags, client, json }) => {
    const preset = getOptionalStringFlag(flags, 'preset')
    if (preset && !YOUTRACK_ISSUE_PRESETS.some((value) => value === preset)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--preset must be one of ${YOUTRACK_ISSUE_PRESETS.join(', ')}`
      )
    }
    const response = await client.call<{ issues: YouTrackIssue[] }>('youtrack.list', {
      preset,
      query: getOptionalStringFlag(flags, 'query'),
      limit: getOptionalPositiveIntegerFlag(flags, 'limit')
    })
    printResult(response, json, formatYouTrackIssueList)
  },
  'youtrack comment add': async ({ flags, client, cwd, json }) => {
    const text = await readCommandBody(flags, cwd, { ...YOUTRACK_BODY_OPTIONS, required: true })
    const response = await client.call<{ idReadable: string; comment: YouTrackComment }>(
      'youtrack.commentAdd',
      { ...buildIssueTarget(flags, cwd, client.isRemote), text },
      { timeoutMs: WRITE_TIMEOUT_MS }
    )
    printResult(response, json, formatYouTrackComment)
  },
  'youtrack state set': async ({ flags, client, cwd, json }) => {
    const response = await client.call<{ issue: YouTrackIssue }>(
      'youtrack.stateSet',
      {
        ...buildIssueTarget(flags, cwd, client.isRemote),
        state: getRequiredStringFlag(flags, 'to')
      },
      { timeoutMs: WRITE_TIMEOUT_MS }
    )
    printResult(response, json, formatYouTrackIssueSaved)
  },
  'youtrack field set': async ({ flags, client, cwd, json }) => {
    const values = getRepeatedStringFlag(flags, 'value')
    const clear = flags.get('clear') === true
    if (clear === values.length > 0) {
      throw new RuntimeClientError('invalid_argument', 'Pass --value (repeatable) or --clear')
    }
    const response = await client.call<{ issue: YouTrackIssue }>(
      'youtrack.fieldSet',
      {
        ...buildIssueTarget(flags, cwd, client.isRemote),
        name: getRequiredStringFlag(flags, 'name'),
        values
      },
      { timeoutMs: WRITE_TIMEOUT_MS }
    )
    printResult(response, json, formatYouTrackIssueSaved)
  },
  'youtrack link add': async ({ flags, client, cwd, json }) => {
    const response = await client.call<{ source: string; type: string; target: string }>(
      'youtrack.linkAdd',
      {
        ...buildIssueTarget(flags, cwd, client.isRemote),
        target: getRequiredStringFlag(flags, 'to'),
        type: getRequiredStringFlag(flags, 'type')
      },
      { timeoutMs: WRITE_TIMEOUT_MS }
    )
    printResult(response, json, ({ source, type, target }) => `${source} ${type} ${target}`)
  },
  'youtrack create': async ({ flags, client, cwd, json }) => {
    const parentId = flags.has('parent') ? getRequiredStringFlag(flags, 'parent').trim() : undefined
    if (parentId === '') {
      throw new RuntimeClientError(
        'invalid_argument',
        '--parent requires a YouTrack issue ID or URL'
      )
    }
    const parentCurrent = flags.get('parent-current') === true
    if (parentId && parentCurrent) {
      throw new RuntimeClientError('invalid_argument', 'Use either --parent or --parent-current')
    }
    const parent = parentCurrent
      ? { current: buildCurrentWorktreeContext(cwd, client.isRemote) }
      : parentId
        ? { id: parentId }
        : undefined
    const params = {
      project: parent
        ? getOptionalStringFlag(flags, 'project')
        : getRequiredStringFlag(flags, 'project'),
      summary: getRequiredStringFlag(flags, 'summary'),
      description: await readCommandBody(flags, cwd, { ...YOUTRACK_BODY_OPTIONS, required: false }),
      fields: parseFieldFlags(getRepeatedStringFlag(flags, 'field'))
    }
    if (parent) {
      const response = await client.call<{ issue: YouTrackIssue; parent: string }>(
        'youtrack.createSubtask',
        { ...params, parent },
        { timeoutMs: 180_000 }
      )
      printResult(
        response,
        json,
        (result) => `${formatYouTrackIssueSaved(result)}\nSubtask of ${result.parent}`
      )
      return
    }
    const response = await client.call<{ issue: YouTrackIssue }>('youtrack.create', params, {
      timeoutMs: WRITE_TIMEOUT_MS
    })
    printResult(response, json, formatYouTrackIssueSaved)
  }
}
