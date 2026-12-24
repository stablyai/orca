import { EngineError, type MirroredTicket, type Project } from '../contracts'
import type { Exec } from '../runner/orca/orca-cli'
import type { ExternalConfig } from './config'
import { pullRequestNow, refreshPullRequests } from './github-pull-requests'
import { readHerdrTasks } from './herdr-tasks'
import type { NotionCard, NotionReader } from './notion-cards'
import { planTickets } from './plan'

function projectChooser(
  { projects: wanted }: ExternalConfig,
  projects: readonly Project[]
): (repo: string | null) => string {
  const idOf = (name: string): string => {
    const matches = projects.filter((project) => project.name === name || project.id === name)
    if (matches.length !== 1) {
      throw new EngineError('invalid', `The engine has ${matches.length} projects named ${name}`)
    }
    return matches[0].id
  }
  const fallback = idOf(wanted.default)
  const byRepo = new Map(Object.entries(wanted.byRepo).map(([repo, name]) => [repo, idOf(name)]))
  return (repo) => (repo && byRepo.get(repo)) || fallback
}

export type Collected = {
  tickets: MirroredTicket[]
  cards: NotionCard[]
  /** Pull requests GitHub did not answer for, shown as herdr last recorded them. */
  unread: string[]
}

/** Reads every source and writes to none. A source that fails stops it, so nothing half read is kept. */
export async function collectTickets(
  config: ExternalConfig,
  engine: { projects: readonly Project[]; keys: readonly string[] },
  notion: NotionReader,
  exec?: Exec
): Promise<Collected> {
  const projectOf = projectChooser(config, engine.projects)
  const [tasks, listed] = await Promise.all([
    readHerdrTasks(config.herdrTasks, config.githubOwner),
    notion.listed()
  ])
  const have = new Set(listed.map(({ key }) => key))
  // Also those already in the engine, so a card given to someone else keeps its state.
  const keys = [...new Set([...tasks.map(({ key }) => key), ...engine.keys])]
  const [more, { now, unread }] = await Promise.all([
    notion.byKey(keys.filter((key) => !have.has(key))),
    refreshPullRequests(
      tasks.flatMap(({ pullRequests }) => pullRequests),
      config.githubOwner,
      exec
    )
  ])
  const cards = [...listed, ...more]
  const tickets = planTickets({
    tasks: tasks.map((task) => ({
      ...task,
      pullRequests: task.pullRequests.map((pull) => pullRequestNow(pull, now))
    })),
    cards,
    heldKeys: config.heldKeys,
    projectOf
  })
  return { tickets, cards, unread }
}
