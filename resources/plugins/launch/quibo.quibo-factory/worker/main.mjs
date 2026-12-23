import { registerAgents } from './agents.mjs'
import { watchNeedsOmar } from './alerts.mjs'
import { watchBudgets } from './budget.mjs'
import { createPhaseMapper, COLUMN_IDS } from './phase-columns.mjs'
import { registerCompose } from './compose.mjs'
import { registerDetail } from './detail.mjs'
import { registerDiffComment } from './diff-comment.mjs'
import { registerInbox } from './inbox.mjs'
import { registerNeedsOmar } from './needs-omar.mjs'
import { createPgFeed, PgReaderError } from './quibo-core.mjs'
import { createProjects } from './projects.mjs'
import { bindProjects, MissingDsnError, openReader } from './reader.mjs'
import { registerPanels } from './panels.mjs'
import { registerSampleMode, sampleMode } from './sample-mode.mjs'
import { startHealthStatus } from './health-status.mjs'
import { registerShellCommands } from './shell-commands.mjs'
import { createStatusRules, toTicketCard } from './ticket-card.mjs'
import { registerWorkerHandlers } from './workers.mjs'
import { watchUnread } from './unread.mjs'
import { registerInsights } from './insights.mjs'
import { createUsage, registerUsage } from './usage.mjs'
import { registerWorktree } from './worktree.mjs'
import { createEngineSource, isEngineError } from './engine.mjs'
import { registerEngineActions } from './engine-actions.mjs'
import { startEngineConnectionStatus } from './engine-connection-status.mjs'
import { registerMachineLabels } from './engine-machine-labels.mjs'
import { registerGoals } from './engine-goals.mjs'
import { registerBudgets } from './engine-budgets.mjs'
import { registerMembers } from './engine-members.mjs'
import { registerNewTicket } from './engine-new-ticket.mjs'
import { registerMachines } from './engine-machines.mjs'
import { registerEngineSession } from './engine-session.mjs'
import { registerOrgDefinitions } from './engine-definitions.mjs'
import { registerWorkflows } from './engine-workflows.mjs'
import { registerLibrary } from './library.mjs'
import { registerOrgConfig } from './org-config.mjs'
import { registerOrganisationSwitcher } from './organisation-switcher.mjs'
import { migrateOrganisations } from './organisations.mjs'

const TICKET_LIMIT = 500

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  const projects = createProjects(orca)
  bindProjects(projects.session)
  const engine = createEngineSource(orca)
  registerInbox(orca, engine)
  watchUnread(orca)
  // A refused write leaves the single-engine settings in use.
  await migrateOrganisations(orca).catch(() => {})
  watchNeedsOmar(orca, registerNeedsOmar(orca, engine.openTickets, engine))
  // Sends what was still queued when the worker last stopped.
  const compose = registerCompose(orca, projects.session)
  void compose.flush().catch(() => {})
  registerSampleMode(orca)
  registerPanels(orca, projects.session)
  const usage = createUsage(orca)
  registerUsage(orca, usage)
  watchBudgets(orca, usage)
  registerInsights(orca)
  registerWorktree(orca)
  registerAgents(orca, projects.session)
  const monitor = startHealthStatus(orca, projects.health)
  const ticketFeed = createPgFeed({ channel: 'tickets' })
  orca.panels.handle('organisation', () => engine.organisation())
  registerOrganisationSwitcher(orca, engine, registerShellCommands(orca))
  registerLibrary(orca)
  registerMachineLabels(orca, engine)
  registerMachines(orca, engine)
  registerGoals(orca, engine)
  registerMembers(orca, engine)
  registerNewTicket(orca, engine)
  registerBudgets(orca, engine)
  startEngineConnectionStatus(orca, engine)
  registerEngineActions(orca, engine)
  registerEngineSession(orca, engine)
  registerWorkflows(orca, engine)
  registerOrgDefinitions(orca, engine)
  registerOrgConfig(orca)
  registerDetail(orca, engine.openTickets)

  async function readTickets(envFile, sample, open = openReader) {
    // One reader per load: loads are user-driven, and a changed DSN applies at once.
    const reader = await open(envFile, sample)
    try {
      if (reader.connection) {
        void ticketFeed.follow(reader.connection)
      } else {
        ticketFeed.stop()
      }
      return await reader.tickets(TICKET_LIMIT)
    } finally {
      await reader.close()
    }
  }

  async function setting(key, fallback = '') {
    return String((await orca.settings.get(key)) ?? '').trim() || fallback
  }

  registerWorkerHandlers(orca, projects.selected, engine)
  registerDiffComment(
    orca,
    projects.session,
    async () => readTickets(await setting('envFile'), await sampleMode(orca)),
    compose.submit
  )

  orca.panels.handle(
    'tickets-revision',
    async () => ticketFeed.revision() + engine.revision()
  )

  orca.panels.handle('tickets', () =>
    engine.consistent(async () => {
      const column = createPhaseMapper(await setting('phaseColumns'))
      const envFile = await setting('envFile')
      const canaryPattern = await setting('canaryPattern')
      const rules = createStatusRules({
        waiters: await setting('needsHumanWaiters', 'human'),
        canaryPattern,
        autoCloseWorkflows: await setting('autoCloseWorkflows')
      })
      const statusLabels = {
        needsHuman: await setting('needsHumanLabel', 'Needs human'),
        canary: canaryPattern ? await setting('canaryLabel', 'Canary') : null
      }
      const sample = await sampleMode(orca)
      try {
        const rows = await readTickets(envFile, sample, engine.openTickets)
        const columns = Object.fromEntries(COLUMN_IDS.map((id) => [id, []]))
        const unmapped = []
        for (const row of rows) {
          const target = column(row.phase)
          ;(target ? columns[target] : unmapped).push(toTicketCard(row, rules))
        }
        return { columns, unmapped, error: null, statusLabels, sample }
      } catch (error) {
        if (error instanceof PgReaderError) {
          // Notice the outage now rather than at the next steady probe.
          void monitor.check()
        }
        // Other errors may quote the connection string.
        const safe =
          error instanceof PgReaderError || error instanceof MissingDsnError || isEngineError(error)
        const message = safe ? error.message : 'Cannot connect to the factory database'
        return { columns: null, unmapped: [], error: message }
      }
    })
  )
}
