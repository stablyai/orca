// Private build only: `orca cloud bots open <run> [--task <key>]`. Resolves a run's worktree (the
// task's cloud workspace, its branch, who writes to it) and hands it to the Orca app through
// `orca://cloud-bots/run?id=…&task=…` when the active takeover is the caller's own. The app asks
// once before opening, then uses the run view's Open path. Nothing here takes over or changes the run: a
// worktree that isn't yours to open says how to take it over in the app.
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RunDetail, WorkspaceView } from '../../shared/cloud-bots/cloud-bots-run-wire'
import { TaskKey } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import { formatCloudBotRunOpenLink } from '../../shared/cloud-bots-gateway/cloud-bots-run-open-link'
import type { CommandHandler } from '../dispatch/dispatch'
import { resolveCloudCredentials } from './cloud-credentials'
import { printCloudResult } from './cloud-format'
import { gatewayFor } from './cloud-bots-gateway'
import { meOf, resolveRunId, runReferenceFlag } from './cloud-bots-selectors'
import type { CloudHandlerDeps } from './cloud-operations'

export type CloudBotWorktree = {
  runId: string
  botId: string
  taskKey: string
  workspaceId: string
  branch: string
  headSha: string | null
  writer: WorkspaceView['writer']
  takeoverState: string
  retention: WorkspaceView['retention']
  /** You hold `operate` and the active takeover is yours: the app will offer to open it. */
  canOpen: boolean
  link: string
}

function pickWorkspace(run: RunDetail, task: string | undefined): WorkspaceView {
  if (task !== undefined) {
    const workspace = run.workspaces.find((entry) => entry.taskKey === task)
    if (!workspace) {
      throw new RuntimeClientError('cloud_not_found', `Task ${task} has no worktree in this run.`, {
        tasks: run.workspaces.map((entry) => entry.taskKey),
        nextSteps: [`See its tasks: orca cloud bots inspect ${run.runId}`]
      })
    }
    return workspace
  }
  if (run.workspaces.length === 1) {
    return run.workspaces[0]
  }
  if (run.workspaces.length === 0) {
    throw new RuntimeClientError('cloud_not_found', 'This run has no worktree yet.', {
      nextSteps: [`Check later: orca cloud bots inspect ${run.runId}`]
    })
  }
  throw new RuntimeClientError(
    'selector_ambiguous',
    `This run has ${run.workspaces.length} worktrees. Pass --task to pick one.`,
    {
      choices: run.workspaces.map((entry) => ({
        task: entry.taskKey,
        workspaceId: entry.workspaceId
      }))
    }
  )
}

/** The takeover is active and its writer is this caller (another teammate's takeover is theirs alone). */
function yoursToOpen(run: RunDetail, workspace: WorkspaceView, userId: string): boolean {
  return (
    run.me.capabilities.includes('operate') &&
    workspace.takeoverState === 'active' &&
    workspace.writer.holder === 'human' &&
    workspace.writer.userId === userId
  )
}

export function worktreeOf(
  run: RunDetail,
  workspace: WorkspaceView,
  userId: string
): CloudBotWorktree {
  return {
    runId: run.runId,
    botId: run.botId,
    taskKey: workspace.taskKey,
    workspaceId: workspace.workspaceId,
    branch: workspace.workRef.replace(/^refs\/heads\//, ''),
    headSha: workspace.workHeadSha ?? null,
    writer: workspace.writer,
    takeoverState: workspace.takeoverState,
    retention: workspace.retention,
    canOpen: yoursToOpen(run, workspace, userId),
    link: formatCloudBotRunOpenLink({ runId: run.runId, taskKey: workspace.taskKey })
  }
}

function refusal(run: RunDetail, worktree: CloudBotWorktree): RuntimeClientError {
  const nextSteps: string[] = []
  const data = { worktree, nextSteps }
  if (!run.me.capabilities.includes('operate')) {
    return new RuntimeClientError(
      'cloud_forbidden',
      "You can see this worktree but can't open it. The bot's admins and the person who asked can take it over.",
      data
    )
  }
  if (worktree.takeoverState === 'active' && worktree.writer.holder === 'human') {
    // Another teammate's takeover: theirs alone to open (the server's open gate agrees).
    return new RuntimeClientError(
      'cloud_bots_takeover_required',
      'Someone else has taken this task over. Only they can open its worktree.',
      data
    )
  }
  if (worktree.takeoverState === 'fencing') {
    return new RuntimeClientError(
      'cloud_bots_takeover_pending',
      'Still stopping the bot’s writes. Try again in a moment.',
      {
        ...data,
        nextSteps: [`Try again: orca cloud bots open ${run.runId} --task ${worktree.taskKey}`]
      }
    )
  }
  return new RuntimeClientError(
    'cloud_bots_takeover_required',
    'Take over this task in the Orca app to open its worktree.',
    {
      ...data,
      nextSteps: [
        `Open the run in Orca, then Take over: ${formatCloudBotRunOpenLink({ runId: run.runId, taskKey: null })}`
      ]
    }
  )
}

export function createCloudBotsOpenHandler(getDeps: () => CloudHandlerDeps): CommandHandler {
  return async ({ flags, json }) => {
    const deps = getDeps()
    const reference = runReferenceFlag(flags, 'run')
    const task = getOptionalStringFlag(flags, 'task')
    if (task !== undefined && !TaskKey.safeParse(task).success) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--task must be a task key from `orca cloud bots inspect`.',
        {
          field: 'task'
        }
      )
    }
    const api = gatewayFor(deps)
    const run = await api.call('getRun', { runId: await resolveRunId(api, reference) })
    const workspace = pickWorkspace(run, task)
    // Whose takeover it is decides; without knowing who we are, we can't say the app will open it.
    const me = await meOf(deps)
    if (!me) {
      throw new RuntimeClientError(
        'cloud_unreachable',
        "Couldn't confirm who these credentials act for, so the worktree wasn't handed to Orca.",
        { nextSteps: ['Check your network, then try again.'] }
      )
    }
    const worktree = worktreeOf(run, workspace, me.userId)
    if (!worktree.canOpen) {
      throw refusal(run, worktree)
    }
    // Inside an Orca Cloud workspace there is no Orca app to hand to; nor when asked not to.
    const inVm =
      resolveCloudCredentials(deps.env, { fs: deps.fs, home: deps.home }).workspaceId !== null
    const launch = flags.get('no-launch') !== true && !inVm && deps.openUrl !== undefined
    if (launch) {
      deps.openUrl!(worktree.link)
    }
    printCloudResult({ ...worktree, launched: launch }, json, (value) =>
      value.launched
        ? `Sent ${value.taskKey} (${value.branch}) to Orca. Confirm Open there.`
        : `Open ${value.taskKey} (${value.branch}) in Orca: ${value.link}`
    )
  }
}
