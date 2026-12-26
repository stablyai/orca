import { rename, rm, writeFile } from 'node:fs/promises'

/** The coordinator chart's term (HA: the Lease term). Joined workers refuse a coordinator of a lower
 *  term than one they saw, so a fenced ex-leader cannot serve them. Unset (plain mode): no term. */
export function coordinatorEpoch(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.ORCA_COORDINATOR_EPOCH?.trim()
  const epoch = Number(raw)
  return raw && Number.isSafeInteger(epoch) && epoch >= 1 ? epoch : undefined
}

/** HA: tells the supervisor that this term is served, so it routes the hosts here. Every worker
 *  handshake already carries the term; waiting for hosts would deadlock, as they reach this replica
 *  only once it is routed. */
export async function announceCoordinatorTerm(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const file = env.ORCA_COORDINATOR_ANNOUNCE_FILE?.trim()
  const epoch = coordinatorEpoch(env)
  if (!file || !env.ORCA_COORDINATOR_LEASE_FILE?.trim() || epoch === undefined) {
    return
  }
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify({ epoch })}\n`, { mode: 0o644 })
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}
