/** Narrows a failure `wslMoveResetReason` calls `other` onto fixed codes; its text never leaves. */
import type { WslMoveResetDetail } from '#shared/wsl-move/wsl-move-reset-detail'

const DETAIL_BY_HOST_CODE: ReadonlyMap<string, WslMoveResetDetail> = new Map([
  ['runtime_unavailable', 'host_unavailable'],
  ['invalid_argument', 'host_refused_request']
])

// Ordered: the first match names the failure.
const DETAIL_PATTERNS: readonly [RegExp, WslMoveResetDetail][] = [
  [/orcad_migration_project_group_id_conflict/u, 'group_conflict'],
  [/orcad_migration_repository_id_conflict/u, 'project_conflict'],
  [/orcad_migration_folder_workspace_id_conflict/u, 'folder_conflict'],
  [/orcad_migration_source_not_this_host/u, 'host_not_this_distro'],
  [/^Update Orca on the destination host/u, 'host_update_needed'],
  [/^orcad_migration_status_failed:/u, 'host_status_failed'],
  [/^orcad_migration_[a-z]+_failed:runtime_unavailable/u, 'host_unavailable'],
  [
    /^orcad_migration_[a-z]+_failed:.*(Persistence flush|Cannot flush|database is locked|database or disk is full|readonly database|disk I\/O error|ENOSPC|EDQUOT|EROFS|EIO)/u,
    'host_save_failed'
  ],
  [/^orcad_migration_catalog_state_/u, 'host_reply_invalid']
]

export function wslMoveResetDetail({
  detail,
  errorCode,
  hostErrorCode
}: {
  detail: string
  errorCode?: string
  hostErrorCode?: string
}): WslMoveResetDetail {
  const known =
    DETAIL_PATTERNS.find(([pattern]) => pattern.test(detail))?.[1] ??
    DETAIL_BY_HOST_CODE.get(hostErrorCode ?? '')
  if (known) {
    return known
  }
  if (hostErrorCode || /^orcad_migration_[a-z]+_failed:/u.test(detail)) {
    return 'host_error'
  }
  return /^(E[A-Z0-9]+|UNKNOWN)$/u.test(errorCode ?? '') ? 'local_file_error' : 'unlisted'
}
