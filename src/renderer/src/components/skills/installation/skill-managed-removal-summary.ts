import type { SkillInstallResult } from '../../../../../shared/skills/installation/skill-install-contract'
import type { SkillRemoveOperation } from '../../../../../shared/skills/sharing/skill-sharing-contract'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { uncheckedNote } from './skill-managed-install-labels'

function managedRemovalNotice(removed: number, preserved: number): string {
  if (preserved === 0) {
    return translate('auto.components.skills.managedRemoval.removed', '{{removed}} removed.', {
      removed
    })
  }
  return translate(
    'auto.components.skills.managedRemoval.removedPreserved',
    '{{removed}} removed · {{count}} modified skills preserved.',
    {
      removed,
      count: preserved,
      defaultValue_one: '{{removed}} removed · {{count}} modified skill preserved.'
    }
  )
}

export function managedRemovalKeptForHost(
  kept: Extract<SkillRemoveOperation, { status: 'kept-for-host' }>,
  t: Translate = translate
): string {
  if (kept.unreadableRecord) {
    return t(
      'auto.components.skills.managedRemoval.recordUnreadable',
      'Nothing was removed, because Orca can’t read this install record: {{path}}. Close the program that is using it, or repair its permissions. If that doesn’t help, delete this file. Orca then no longer lists the skill it belongs to, but keeps that skill’s files.',
      { path: kept.unreadableRecord }
    )
  }
  return kept.reason === 'host-owns'
    ? t(
        'auto.components.skills.managedRemoval.hostOwns',
        'The {{distro}} host manages this skill now. Remove it there.',
        { distro: kept.distro }
      )
    : (uncheckedNote({ distro: kept.distro, stopped: kept.reason === 'stopped' }, t) ?? '')
}

export function summarizeManagedSkillRemoval(
  operations: readonly SkillRemoveOperation[],
  installCount: number
): {
  lastResult: SkillInstallResult | null
  notice: string | null
  removed: number
  complete: boolean
} {
  const values = operations.flatMap((operation) =>
    operation.status === 'ok' ? [operation.value] : []
  )
  const removed = values.filter((value) => value.status === 'removed').length
  const preserved = values.filter((value) => value.status === 'conflict').length
  return {
    lastResult: values.at(-1) ?? null,
    notice: installCount > 1 ? managedRemovalNotice(removed, preserved) : null,
    removed,
    complete: preserved === 0 && values.every((value) => value.status !== 'failed')
  }
}
