import { EngineError, type EngineContext, type RunRequest } from '../../contracts'
import type { Broker } from '../../broker'
import { cleanLaunch } from '../../broker/clean-launch'
import { writeLaunchFiles } from '../launch-files'
import { catchUpWithRemote, existingTicketBranch, onTicketBranch } from './git-workspace'
import type { createOrcaCli, Exec } from './orca-cli'
import { requirePrompt } from './require-prompt'
import type { orcaRunnerOptions } from './runner-options'
import type { SessionRecord } from './session-records'
import { sessionId, sessionRun } from './session-id'
import { stateOf, ticketBranch, ticketSlug } from './session-view'
import { preparedPrompt, type RunWorkspace } from './workspace-dependencies'

type LaunchTools = {
  context: Pick<EngineContext, 'config'> & {
    definitions: Pick<EngineContext['definitions'], 'enabled'>
    broker?: Broker
  }
  exec: Exec
  execFor: (who: string, project: RunRequest['project'], branch: string | null) => Promise<Exec>
  releaseEarlier: (ticketId: string) => Promise<SessionRecord | null>
  cli: ReturnType<typeof createOrcaCli>
  options: ReturnType<typeof orcaRunnerOptions.parse>
}

/** Prepares the ticket's workspace and starts its agent there. */
export async function launchTicket(
  request: RunRequest,
  { context, exec, execFor, releaseEarlier, cli, options }: LaunchTools
): Promise<SessionRecord> {
  const { ticket, project } = request
  const base = {
    id: sessionId('orca', request),
    ticketId: ticket.id,
    run: sessionRun(request)
  }
  const location = project.repo ?? project.folder
  if (!location) {
    throw new EngineError('invalid', 'the project has no repository or folder')
  }
  const kind = project.repo ? 'repo' : 'folder'
  const guarded = await execFor(base.id, project, null)
  const earlier = await releaseEarlier(ticket.id)
  await cli.addRepo(location, project.repo ? 'git' : 'folder')

  async function launchIn(workspace: RunWorkspace): Promise<SessionRecord> {
    const prompt = await preparedPrompt(guarded, request, workspace)
    await writeLaunchFiles(exec, workspace.path, await context.definitions.enabled())
    const clean = await cleanLaunch(context, base.id, project.repo, {
      workspace,
      agent: options.agent,
      prompt
    })
    const launched =
      clean?.launched ?? (await cli.launchAgent(workspace.selector, options.agent, prompt))
    const { outcome, worktreeId } = launched
    await requirePrompt(cli, launched.prompt?.outcome, outcome.handle)
    return {
      ...base,
      kind,
      workspacePath: workspace.path,
      worktreeId,
      branch: workspace.branch,
      terminalHandle: outcome.handle,
      paneKey: outcome.paneKey ?? null,
      ...(clean ? { broker: clean.broker } : {})
    }
  }

  if (kind === 'folder') {
    return launchIn({ selector: `path:${location}`, path: location, branch: null })
  }
  const listed = await cli.worktrees(location)
  const branch = earlier?.branch ?? ticketBranch(ticket)
  const existing = listed.worktrees.find(
    (entry) => entry.branch.replace(/^refs\/heads\//, '') === branch
  )
  if (existing) {
    const { terminals, truncated } = await cli.terminals()
    const occupied = terminals.some(
      (entry) => entry.worktreeId === existing.id && stateOf(entry) !== 'dead'
    )
    // A lost record leaves no other way to know whether an agent is still in there.
    if (!earlier && (truncated || occupied)) {
      throw new EngineError('invalid', 'the ticket worktree may still have a running agent')
    }
    await catchUpWithRemote(guarded, existing.path, options.remote, branch, request)
    return launchIn({ selector: `id:${existing.id}`, path: existing.path, branch })
  }
  if (listed.truncated) {
    throw new EngineError('invalid', 'too many worktrees to tell whether the ticket has one')
  }
  // A relaunch after cleanup continues the pushed branch and its pull request.
  const earlierWork = await existingTicketBranch(guarded, location, options.remote, branch)
  // Created without an agent, so the definitions are in place before one starts.
  const created = await cli.createWorktree({
    repoPath: location,
    name: `quibo-${ticketSlug(ticket)}`,
    branch,
    baseBranch: earlierWork ?? options.baseBranch,
    setup: options.setup
  })
  const made =
    created.worktree ??
    (await cli.worktrees(location)).worktrees.find(
      (entry) => entry.branch.replace(/^refs\/heads\//, '') === branch
    )
  if (!made) {
    throw new EngineError('invalid', 'the new worktree could not be read')
  }
  const madeBranch = await onTicketBranch(exec, made, branch, earlierWork)
  return launchIn({
    selector: `id:${made.id}`,
    path: made.path,
    branch: madeBranch,
    setupMayRun: options.setup !== 'skip'
  })
}
