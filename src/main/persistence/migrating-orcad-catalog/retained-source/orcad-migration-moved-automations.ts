/** Moves carry automations disabled, which every server version accepts; re-enable those that ran here once the move commits. */
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { Automation } from '../../../../shared/automations/automation-definition'
import { isRetainedOrcadMigrationSourceCutover } from '../../../../shared/orcad-migration/orcad-migration-source-cutover'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import {
  ORCAD_MIGRATION_DESTINATION_UNSUPPORTED,
  migrationRequestsToAnsweringServer,
  type CatalogRequestOptions
} from '../../../managed-server/migration/catalog/orcad-migration-request'
import {
  listOrcadMigrationCutoverChainForTarget,
  listOrcadMigrationSourceCutovers,
  writeOrcadMigrationSourceCutover
} from '../cutover-journals/orcad-migration-cutover-journal'

/** Resolves false when the server answers that it can't; throws when it can't be reached. */
export type EnableServerAutomation = (automation: Automation) => Promise<boolean>

const enablesInFlight = new Map<string, Promise<string[]>>()

/** Returns the moved automations the server refused to re-enable; unreachable ones retry next connect. */
export function enableMovedOrcadAutomations(
  userDataPath: string,
  migrationId: string,
  enable: EnableServerAutomation
): Promise<string[]> {
  const pending = enablesInFlight.get(migrationId)
  if (pending) {
    return pending
  }
  const run = enableOnce(userDataPath, migrationId, enable).finally(() =>
    enablesInFlight.delete(migrationId)
  )
  enablesInFlight.set(migrationId, run)
  return run
}

/** A delta move must not strand enables an earlier move of the same host still owes. */
export async function enableMovedOrcadAutomationsForTarget(
  userDataPath: string,
  sshTargetId: string,
  enable: EnableServerAutomation
): Promise<string[]> {
  const leftDisabled: string[] = []
  for (const cutover of listOrcadMigrationCutoverChainForTarget(userDataPath, sshTargetId)) {
    leftDisabled.push(
      ...(await enableMovedOrcadAutomations(userDataPath, cutover.migrationId, enable))
    )
  }
  return leftDisabled
}

async function enableOnce(
  userDataPath: string,
  migrationId: string,
  enable: EnableServerAutomation
): Promise<string[]> {
  const cutover = listOrcadMigrationSourceCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  const ids = cutover?.automationsToEnableOnServer
  if (!cutover || !isRetainedOrcadMigrationSourceCutover(cutover) || !ids?.length) {
    return []
  }
  const moved = new Map(
    cutover.manifest.payload.dormantState?.automations?.map((entry) => [entry.id, entry])
  )
  const unreachable: string[] = []
  const leftDisabled: string[] = []
  for (const id of ids) {
    const automation = moved.get(id)
    if (!automation) {
      continue
    }
    try {
      if (!(await enable(automation))) {
        leftDisabled.push(id)
      }
    } catch (error) {
      console.warn('[ssh] Could not re-enable a moved automation on its server:', error)
      unreachable.push(id)
    }
  }
  const current = listOrcadMigrationSourceCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (current) {
    writeOrcadMigrationSourceCutover(userDataPath, {
      ...current,
      automationsToEnableOnServer: unreachable
    })
  }
  return leftDisabled
}

// The server stores the moved row as sent; any later edit, ours included, changes updatedAt.
const ServerAutomationSchema = lazyZodSchema(() =>
  z.object({ automation: z.object({ updatedAt: z.number() }) })
)

/** Uses automation.show/update, which servers had before migrations; re-sending dtstart skips occurrences missed during the move. */
export async function enableRemoteOrcadAutomation(
  pairingCode: string,
  automation: Automation,
  options: CatalogRequestOptions = {}
): Promise<boolean> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('orcad_migration_pairing_code_invalid')
  }
  const request = migrationRequestsToAnsweringServer(pairing, options)
  try {
    const shown = await request('automation.show', { id: automation.id })
    if (!shown.ok) {
      return false
    }
    const server = ServerAutomationSchema.safeParse(shown.result)
    if (!server.success) {
      return false
    }
    // A lost reply to our own update, or a user's edit on the server since: leave it as it is.
    if (server.data.automation.updatedAt !== automation.updatedAt) {
      return true
    }
    const updated = await request('automation.update', {
      id: automation.id,
      updates: { enabled: true, dtstart: automation.dtstart }
    })
    return updated.ok
  } catch (error) {
    if (error instanceof Error && error.message === ORCAD_MIGRATION_DESTINATION_UNSUPPORTED) {
      return false
    }
    throw error
  }
}
