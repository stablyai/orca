import { permissionPrompt, type Said } from './orca/agent-question'
import type { createSessionRecords, SessionRecord } from './orca/session-records'

type Host = {
  records: ReturnType<typeof createSessionRecords>
  options: { permissionGraceMs: number }
}

/** Kept on disk, so an engine restart neither loses the wait nor starts it over. */
async function keepWait(
  { records }: Host,
  record: SessionRecord,
  permissionWait: SessionRecord['permissionWait']
): Promise<void> {
  record.permissionWait = permissionWait
  const latest = await records.read(record.id)
  if (latest) {
    await records.write({ ...latest, permissionWait })
  }
}

/** Whether a waiting agent's permission prompt may still clear without a person. */
export async function mayStillClear(
  host: Host,
  record: SessionRecord,
  agent: Said
): Promise<boolean> {
  const prompt = permissionPrompt(agent)
  if (!prompt) {
    return false
  }
  if (record.permissionWait?.prompt !== prompt) {
    await keepWait(host, record, { prompt, since: Date.now() })
  }
  return Date.now() - record.permissionWait!.since < host.options.permissionGraceMs
}

/** The agent works again, so the same prompt later on is a new one. */
export async function endPermissionWait(host: Host, record: SessionRecord): Promise<void> {
  if (record.permissionWait) {
    await keepWait(host, record, undefined)
  }
}
