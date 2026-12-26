import type { Bot } from '../../../shared/bot-types'
import type { Repo } from '../../../shared/repository/repo-types'

export type PinSessionProject = (
  bot: Bot | null,
  primary?: Repo,
  env?: Record<string, string>
) => void

/** Agents can request tools before or after guidance. Never carry a pin across spawns. */
export function createLaunchProject() {
  let binding: string | undefined
  let defaults: Record<string, string> | undefined
  const pin: PinSessionProject = (bot, primary, env) => {
    const key = JSON.stringify([
      bot?.id,
      bot?.folderWorkspaceId,
      bot?.projectId,
      primary?.id,
      primary?.path,
      primary?.addedAt
    ])
    if (binding !== undefined && key !== binding) {
      throw new Error('The bot’s project changed during launch. Please retry.')
    }
    binding = key
    defaults ??= env
  }
  return {
    pin,
    get env() {
      return defaults
    }
  }
}
