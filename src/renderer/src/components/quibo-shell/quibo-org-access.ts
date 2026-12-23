import type { Translate } from '@/i18n/use-translate'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'

export function orgRoleLabel(t: Translate, role: string): string {
  switch (role) {
    case 'owner':
      return t('quibo.shell.roles.owner', 'Owner')
    case 'admin':
      return t('quibo.shell.roles.admin', 'Admin')
    case 'member':
      return t('quibo.shell.roles.member', 'Member')
    case 'viewer':
      return t('quibo.shell.roles.viewer', 'Viewer')
    default:
      return role
  }
}

/** The computer whose token may add people, by the engine's own rule; null when none may. */
export function inviteComputer(
  computers: readonly QuiboPipelineComputer[]
): QuiboPipelineComputer | null {
  return (
    computers.find(
      ({ state, snapshot }) =>
        state === 'ready' &&
        ['person', 'engine'].includes(snapshot?.actorKind ?? '') &&
        ['owner', 'admin'].includes(snapshot?.actorRole ?? '')
    ) ?? null
  )
}
