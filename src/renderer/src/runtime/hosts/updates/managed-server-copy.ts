import {
  ORCAD_UPDATE_CHATS_RUNNING_CODE,
  ORCAD_UPDATE_CHATS_UNCOUNTED_CODE,
  ORCAD_UPDATE_LEGACY_CHATS_CODE,
  type OrcadManagedPendingMigrationRow,
  type OrcadManagedRuntimeStatus
} from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { countOrcadTerminals } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { OrcadMigrationBlocker } from '#shared/orcad-migration/orcad-migration-preflight'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  ORCAD_UPDATE_WSL_MOVE_RUNNING_CODE
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { dependencyKindLabel } from './managed-server-dependency-kinds'

export function migrationPhaseLabel(
  phase: OrcadManagedPendingMigrationRow['phase'],
  t: Translate = translate
): string {
  switch (phase) {
    case 'source-fenced':
      return t('auto.components.settings.managedServers.phase.fenced', 'Host locked')
    case 'destination-staged':
      return t('auto.components.settings.managedServers.phase.staged', 'Copy staged')
    case 'destination-committed':
      return t('auto.components.settings.managedServers.phase.committed', 'Copy committed')
    case 'source-retired':
      return t('auto.components.settings.managedServers.phase.retired', 'Finished')
  }
}

export function recoveryLabel(
  recovery: NonNullable<OrcadManagedRuntimeStatus['recovery']>,
  t: Translate = translate
): string {
  switch (recovery.operation) {
    case 'activate':
      return t(
        'auto.components.settings.managedServers.recovery.activate',
        'An update was interrupted'
      )
    case 'rollback':
      return t(
        'auto.components.settings.managedServers.recovery.rollback',
        'A rollback was interrupted'
      )
    case 'decommission':
      return t(
        'auto.components.settings.managedServers.recovery.decommission',
        'A stop was interrupted'
      )
  }
}

/** `null` counts are unknown, never zero: the server did not answer. */
export function terminalCensusLabel(
  terminals: OrcadManagedRuntimeStatus['terminals'],
  t: Translate = translate
): string {
  const count = countOrcadTerminals(terminals)
  if (count === null) {
    return t(
      'auto.components.settings.managedServers.terminals.unknown',
      'Running terminals: unknown'
    )
  }
  return t(
    'auto.components.settings.managedServers.terminals.count',
    'Running terminals: {{count}}',
    { count }
  )
}

/** Copy for Update anyway; it states only what the forced update was verified to keep. */
export function forceUpdateMessage(
  t: Translate = translate,
  held: { uncounted?: true; legacyChatHandoff?: true; liveTerminals?: number } = {}
): string {
  if (held.legacyChatHandoff) {
    return t(
      'auto.components.settings.managedServers.row.forceUpdateLegacyChats',
      'Current chats and terminals can keep running. This older server could interrupt messages sent during the update. Wait until it finishes to send more.'
    )
  }
  if (held.uncounted) {
    return uncountedForceUpdateMessage(t)
  }
  if (held.liveTerminals !== undefined) {
    return t('localBuild.liveTerminals', '{{count}} live terminals will reconnect after restart.', {
      count: held.liveTerminals,
      defaultValue_one: '{{count}} live terminal will reconnect after restart.'
    })
  }
  return t(
    'auto.components.settings.managedServers.row.forceUpdate',
    'Terminals keep running and reconnect after the server restarts.'
  )
}

/** Copy for forcing past a terminal count nobody answered: in-process terminals end with the restart. */
function uncountedForceUpdateMessage(t: Translate = translate): string {
  return t(
    'auto.components.settings.managedServers.row.forceUpdateUncounted',
    'Orca couldn’t count the terminals on this host. The update goes ahead only if no terminal daemon is running there, and any terminals Orca’s server runs itself will end.'
  )
}

export function conversionBlockerLabel(blocker: OrcadMigrationBlocker): string {
  switch (blocker.code) {
    case 'orcad_migration_target_not_found':
      return translate(
        'auto.components.settings.managedServers.blocker.notFound',
        'The SSH host is gone.'
      )
    case 'orcad_migration_target_owned':
    case 'orcad_migration_owner_unrecorded':
      return translate(
        'auto.components.settings.managedServers.blocker.owned',
        'Orca already runs on this SSH host.'
      )
    case 'orcad_migration_direct_ssh_repositories':
    case 'orcad_migration_direct_ssh_folder_workspaces':
      return translate(
        'auto.components.settings.managedServers.blocker.catalog',
        'Projects on this host cannot move yet.'
      )
    case 'orcad_migration_direct_ssh_terminal_leases':
      return translate(
        'auto.components.settings.managedServers.blocker.terminals',
        'Terminals on this host are still running ({{count}}). Close them first.',
        { count: blocker.terminalLeases.length }
      )
    case 'orcad_migration_saved_port_forwards':
      return translate(
        'auto.components.settings.managedServers.blocker.portForwards',
        'Saved port forwards stay with the SSH host.'
      )
    case 'orcad_migration_dependent_state':
      return translate(
        'auto.components.settings.managedServers.blocker.dependents',
        'State that cannot move yet: {{kinds}}.',
        {
          kinds: blocker.dependencies
            .map((dependency) => `${dependencyKindLabel(dependency.kind)} (${dependency.count})`)
            .join(', ')
        }
      )
    case 'orcad_migration_dependency_unverifiable':
      return translate(
        'auto.components.settings.managedServers.blocker.unverifiable',
        'Orca could not read its saved {{sources}}, so it cannot tell what would move.',
        { sources: blocker.sources.map(dependencyKindLabel).join(', ') }
      )
  }
}

// Main's refusal codes, grouped by what the user does next; its English `reason` never reaches UI.
const LIVE_TERMINAL_CODES = new Set([
  'orcad_initial_runtime_live',
  'orcad_update_strands_live_terminals',
  'orcad_update_terminals_running',
  'orcad_update_ends_in_process_terminals',
  'orcad_rollback_orphans_live_terminals',
  'orcad_rollback_strands_live_terminals',
  'orcad_recovery_orphans_live_terminals',
  'orcad_stop_still_running'
])
const UNVERIFIABLE_CODES = new Set([
  'orcad_initial_runtime_unverifiable',
  'orcad_update_terminal_census_unavailable',
  'orcad_update_daemon_protocol_unverifiable',
  'orcad_incumbent_identity_unverifiable',
  'orcad_managed_stop_readiness_unverifiable',
  'orcad_managed_stop_instance_unverifiable',
  'orcad_candidate_preflight_unanswered',
  'orcad_rollback_active_identity_unverifiable',
  'orcad_rollback_census_unavailable',
  'orcad_rollback_daemon_protocol_unverifiable',
  'orcad_rollback_snapshot_unverifiable',
  'orcad_recovery_census_required',
  'orcad_recovery_unverifiable',
  'orcad_stop_cancel_unverifiable'
])
const MIGRATION_CODES = new Set([
  'orcad_rollback_migration_in_progress',
  'orcad_rollback_crosses_migration'
])

export function managedServerOutcomeLabel(
  result: {
    outcome: string
    code?: string
    verdict?: string
    liveTerminals?: number
    firstBlockingChatTitle?: string
  },
  t: Translate = translate
): string {
  const code = result.code ?? ''
  if (code === 'orcad_stop_active_environment') {
    return t(
      'auto.components.settings.managedServers.outcome.defaultServerRowMenu',
      'Not done: this server is the default host for new projects. Change the default from a server’s ⋯ menu before stopping it.'
    )
  }
  // Checked before verdicts: Stop reports a held host as unverifiable.
  if (code === 'orcad_activation_recovery_required') {
    return t(
      'auto.components.settings.managedServers.outcome.recoveryRequired',
      'Not done: an interrupted update or stop holds this host. Use Recover or Cancel stop if Orca offers it, then try again.'
    )
  }
  if (code === 'orcad_snapshot_space_insufficient') {
    return t(
      'auto.components.settings.managedServers.outcome.snapshotSpace',
      'Not done: this host has no room for the copy Orca takes before updating. Free space on the host, then try again.'
    )
  }
  if (code === 'orcad_activation_policy_refused') {
    return t(
      'auto.components.settings.managedServers.outcome.policyRefused',
      'Not done: Orca won’t activate this build on this host. Check the host and update again, or update Orca first if a newer Orca last ran it.'
    )
  }
  if (code === ORCAD_HOST_NEWER_DEFERRAL_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.hostNewer',
      'Not done: a newer Orca last ran this host’s server. Update Orca, then try again.'
    )
  }
  if (code === 'orcad_candidate_preflight_failed') {
    return t(
      'auto.components.settings.managedServers.outcome.preflightFailed',
      'Not done: the new Orca server failed its startup check on this host, so Orca left the host as it was.'
    )
  }
  if (code === ORCAD_UPDATE_LEGACY_CHATS_CODE) {
    return forceUpdateMessage(t, { legacyChatHandoff: true })
  }
  if (code === ORCAD_UPDATE_CHATS_RUNNING_CODE) {
    const title = result.firstBlockingChatTitle?.trim()
    if (title) {
      return t(
        'auto.components.settings.managedServers.outcome.chatInterrupted',
        'Updating could interrupt “{{title}}”. Retry when the chat is idle. Older servers may need the agent to stop first.',
        { title }
      )
    }
    return t(
      'auto.components.settings.managedServers.outcome.chatsRunning',
      'Updating restarts the server and could interrupt a chat. Try again when agents finish. Older servers may count idle chats too.'
    )
  }
  if (code === ORCAD_UPDATE_CHATS_UNCOUNTED_CODE) {
    if ((result.liveTerminals ?? 0) > 0) {
      return t(
        'auto.components.settings.managedServers.outcome.chatsUncountedWithTerminals',
        'This server can’t tell if chats are running. Let chats finish, then save your work and close all terminals in this host’s workspaces, including idle shells. When “Running terminals” shows 0, select Update again.'
      )
    }
    return t(
      'auto.components.settings.managedServers.outcome.chatsUncounted',
      'Orca couldn’t tell whether a restart would interrupt a chat. Try updating again when this host is idle.'
    )
  }
  if (result.verdict === 'live' || LIVE_TERMINAL_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.live',
      'Not done: terminals or kept chats on this server are still active. Close them and try again.'
    )
  }
  if (result.verdict === 'unverifiable' || UNVERIFIABLE_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.unverifiable',
      'Not done: Orca couldn’t confirm what is running on this server. Try again when the host is reachable.'
    )
  }
  if (code === ORCAD_UPDATE_WSL_MOVE_RUNNING_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.wslMoveRunning',
      'Not done: a project is moving onto this server. Orca updates it once the move finishes.'
    )
  }
  if (MIGRATION_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.migration',
      'Not done: a move onto this server is unfinished. Resume it first.'
    )
  }
  if (code === 'orcad_outgoing_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.stopIncomplete',
      'Not done: Orca couldn’t confirm the current server exited, so it did not start the update. Check orcad.log in the server’s install folder under ~/.orca-remote on the host before trying again.'
    )
  }
  if (code === 'orcad_rollback_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.rollbackStopIncomplete',
      'Not done: Orca couldn’t confirm the current server exited, so it did not roll back. Check orcad.log in the server’s install folder under ~/.orca-remote on the host before trying again.'
    )
  }
  if (result.outcome === 'deferred' || result.outcome === 'pending') {
    return t(
      'auto.components.settings.managedServers.outcome.deferred',
      'Not done yet: the server isn’t ready for this. Try again later.'
    )
  }
  return t(
    'auto.components.settings.managedServers.outcome.failed',
    'Orca couldn’t finish this on the server. Try again.'
  )
}
