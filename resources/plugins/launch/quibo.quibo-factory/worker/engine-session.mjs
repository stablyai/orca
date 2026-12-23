import { isEngineError } from './engine.mjs'
import { engineCardId } from './quibo-core.mjs'

const BANNER = 'Running on Mac mini'
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`

/** The viewer to run in a POSIX shell on the runner. */
export function attachCommand(worktree) {
  // `quibo-engine attach` refuses when several agents run there; `orca terminal attach` types into one of them.
  // `env -i`: an SSH terminal carries this computer's Orca settings, not those of the runner's app.
  return `env -i HOME="$HOME" TERM="$TERM" PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin" quibo-engine attach --worktree ${quote(worktree)} --banner ${quote(BANNER)}`
}

/** The runner's workspace for a ticket, among those Orca reaches over SSH. */
export function findRemoteRun(ticket, project, workspaces) {
  const branch = `quibo/ticket-${ticket.number}-${ticket.id.slice(0, 8)}`
  for (const row of workspaces) {
    if (!row.hostId?.startsWith('ssh:')) {
      continue
    }
    if (project.folder) {
      if (row.kind === 'folder' && row.path === project.folder) {
        return { workspaceId: row.id, worktree: `path:${row.path}` }
      }
    } else if (row.branch?.replace(/^refs\/heads\//, '') === branch) {
      return { workspaceId: row.id, worktree: `branch:${branch}` }
    }
  }
  return null
}

const fail = (error) => ({ ok: false, error })

export function registerEngineSession(orca, engine) {
  orca.panels.handle('engine-open-session', async (input) => {
    // Card ids repeat across organisations.
    const switched = async () => (await engine.organisation()) !== input?.organisation
    const changed = () => fail('The organisation changed. Refresh and try again.')
    try {
      const client = await engine.client()
      if (!client) {
        return fail('Set the engine URL in settings to watch remote runs')
      }
      if (await switched()) {
        return changed()
      }
      const [tickets, projects] = await Promise.all([client.tickets.list(), client.members.projects()])
      const ticket = tickets.find((candidate) => engineCardId(candidate) === input?.ticketId)
      const project = ticket && projects.find((candidate) => candidate.id === ticket.projectId)
      if (!project) {
        return fail('The engine no longer lists this ticket')
      }
      const { workspaces } = await orca.host.call('workspace.list')
      const run = findRemoteRun(ticket, project, workspaces)
      if (!run) {
        return fail('No workspace for this run on an SSH host. Add the Mac mini and its project.')
      }
      // The user can switch while the run is being looked up.
      if (await switched()) {
        return changed()
      }
      const { terminalId } = await orca.host.call('terminal.create', {
        workspaceId: run.workspaceId,
        title: `${engineCardId(ticket)} · ${BANNER}`,
        command: attachCommand(run.worktree)
      })
      await orca.host.call('terminal.focus', { terminalId })
      return { ok: true, error: null }
    } catch (error) {
      return fail(isEngineError(error) ? error.message : 'Could not open the session')
    }
  })
}
