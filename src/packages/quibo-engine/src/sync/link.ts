import { EngineError, type Database, type Queryable } from '../contracts'

async function identity(db: Queryable): Promise<string> {
  const [row] = await db.query<{ id: string }>('SELECT id FROM database_identity')
  return row.id
}

/** The org a central database holds; refuses one that is itself a local copy. */
export async function centralOrg(central: Database): Promise<string> {
  const rows = await central.query('SELECT 1 FROM sync_state')
  if (rows.length > 0) {
    throw new EngineError('invalid', 'A local database cannot be used as the central one')
  }
  return identity(central)
}

export async function requireSameSchema(local: Database, central: Database): Promise<void> {
  const [mine, theirs] = [await local.schemaVersion(), await central.schemaVersion()]
  if (mine === theirs) {
    return
  }
  // Why: a newer local copy means this computer updated first, and updating again cannot help.
  throw new EngineError(
    'update-required',
    mine > theirs
      ? 'The database owner needs to update first. Once their updated Quibo has started, restart this one'
      : 'Database versions differ; update Quibo'
  )
}

export async function linkedOrg(local: Queryable): Promise<string | undefined> {
  const [row] = await local.query<{ org_id: string }>('SELECT org_id FROM sync_state')
  return row?.org_id
}

export function refuseOtherOrg(): never {
  throw new EngineError('invalid', 'This local database belongs to another organization')
}

/** Turns an empty database into this machine's copy of one org. Safe to repeat. */
export async function linkLocalDatabase(local: Database, central: Database): Promise<void> {
  await requireSameSchema(local, central)
  const org = await centralOrg(central)
  await local.transaction(async (tx) => {
    await tx.query('LOCK TABLE sync_state IN EXCLUSIVE MODE')
    const linked = await linkedOrg(tx)
    if (linked !== undefined) {
      if (linked !== org) {
        refuseOtherOrg()
      }
      return
    }
    if ((await identity(tx)) === org) {
      throw new EngineError('invalid', 'The local and central databases are the same')
    }
    const used = await tx.query(
      `SELECT 1 FROM members UNION ALL SELECT 1 FROM projects
       UNION ALL SELECT 1 FROM events UNION ALL SELECT 1 FROM tickets
       UNION ALL SELECT 1 FROM goals LIMIT 1`
    )
    if (used.length > 0) {
      throw new EngineError(
        'invalid',
        'Only an empty database can become a local copy: point QUIBO_ENGINE_DSN at a new one. Existing data is not moved'
      )
    }
    await tx.query('INSERT INTO sync_state (org_id) VALUES ($1)', [org])
  })
}
