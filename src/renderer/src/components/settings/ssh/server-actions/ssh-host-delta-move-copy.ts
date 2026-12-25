import type {
  OrcadDeltaMoveResult,
  OrcadDeltaMoveRow
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  conversionBlockerLabel,
  managedServerOutcomeLabel
} from '../../runtime-environments/managed-servers/managed-server-copy'

export function deltaMoveRowLabel(row: OrcadDeltaMoveRow, t: Translate = translate): string {
  switch (row.kind) {
    case 'repository':
      return t('auto.components.settings.deltaMove.kind.repository', 'Repository {{name}}', {
        name: row.label
      })
    case 'folder-workspace':
      return t('auto.components.settings.deltaMove.kind.folder', 'Folder {{name}}', {
        name: row.label
      })
    case 'project-group':
      return t('auto.components.settings.deltaMove.kind.group', 'Project group {{name}}', {
        name: row.label
      })
  }
}

export function deltaMoveRefusalLabel(
  result: Extract<OrcadDeltaMoveResult, { outcome: 'refused' }>,
  t: Translate = translate
): string {
  if (result.conflictPath) {
    return t(
      'auto.components.settings.deltaMove.pathConflict',
      'Nothing was moved: {{path}} is already on this host’s Orca server as a different project. To use the server’s project, close this and choose “Keep the server’s version…” from the host’s menu.',
      { path: result.conflictPath }
    )
  }
  return (
    result.blockers?.map((blocker) => conversionBlockerLabel(blocker)).join(' ') ||
    managedServerOutcomeLabel(result, t)
  )
}
