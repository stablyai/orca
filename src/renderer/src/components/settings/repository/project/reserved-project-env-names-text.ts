import type { Translate } from '@/i18n/use-translate'
import { isAllowedProjectEnvName } from '#shared/project/project-env-names'

/** Says which of these names never reach a terminal or an agent; null when all of them do. */
export function reservedProjectEnvNamesText(names: readonly string[], t: Translate): string | null {
  const reserved = names.filter((name) => !isAllowedProjectEnvName(name))
  return reserved.length > 0
    ? t(
        'settings.project.env.reservedNames',
        'Orca does not pass {{names}} on to terminals and agents',
        { names: reserved.join(', ') }
      )
    : null
}
