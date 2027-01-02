// What a bot's offer may ask for here: a permission mode its agent has, and a project on this computer.
import type { BotAgent } from '#shared/bot-types'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { BotProposal } from '#shared/bots/create/bot-proposal'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import type { Project } from '#shared/project/project-types'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

/** The full store rows: client listings hide retained SSH rows, whose projects would look local. */
export type BotProjectCatalog = Partial<
  Pick<RuntimeStore, 'getProjects' | 'getProjectHostSetups' | 'getRepos'>
>

function isHere(catalog: BotProjectCatalog, project: Project): boolean {
  return getProjectHostIds(
    project,
    catalog.getProjectHostSetups?.() ?? [],
    catalog.getRepos?.() ?? []
  ).has(LOCAL_EXECUTION_HOST_ID)
}

const nameKey = (name: string): string => normalizeTypedName(toSafeDisplayLine(name))

/** `--project` as the card keeps it. The name is the one this host had for it then. */
export function resolveOfferProject(
  catalog: BotProjectCatalog,
  selector: string
): NonNullable<BotProposal['project']> {
  const projects = catalog.getProjects?.() ?? []
  // An exact id must not fall through to another project whose name equals it.
  const byId = projects.find((project) => project.id === selector)
  const matches = byId
    ? [byId]
    : projects.filter((project) => nameKey(project.displayName) === nameKey(selector))
  const here = matches.filter((project) => isHere(catalog, project))
  const [project] = here
  if (!project) {
    throw new InvalidArgumentError(
      `No project ${selector} on this computer; no card was shown. \`orca project list\` shows them.`
    )
  }
  if (here.length > 1) {
    throw new InvalidArgumentError(
      `Ambiguous --project ${selector}: ${here.length} projects are named that. Use the project id: ${here.map(({ id }) => id).join(', ')}.`
    )
  }
  const { id, displayName } = project
  const name = toSafeDisplayLine(displayName)
  const shared = projects.some(
    (other) => other.id !== id && nameKey(other.displayName) === nameKey(displayName)
  )
  return { id, name: !name ? id : shared ? `${name} (${id})` : name }
}

/** At the owner's press: without it, a bot whose project is gone would be made with none. */
export function assertOfferProjectHere(catalog: BotProjectCatalog, projectId: string): void {
  // Only that it exists: a remote owner's Edit also lists this host's SSH projects.
  if (!catalog.getProjects?.().some(({ id }) => id === projectId)) {
    throw new InvalidArgumentError(
      'That project is no longer on this computer. Edit the card to change or remove it.'
    )
  }
}

/** Refused, never swapped: the card must show what the bot will run as. */
export function assertOfferPermission(agent: BotAgent, mode: AgentChatPermissionMode): void {
  const modes = agentChatPermissionModes(agent)?.modes
  if (!modes?.includes(mode)) {
    const label = tuiAgentDisplayName(agent) ?? agent
    throw new InvalidArgumentError(
      modes
        ? `${label} can’t run with --permission ${mode} here. It takes: ${modes.join(', ')}.`
        : `${label} never asks for approval, so --permission can’t limit it. Leave it out, or choose another --agent.`
    )
  }
}
