import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type Database from '../sqlite/sync-database'
import type {
  FeishuDmAllowlist,
  FeishuGroupPolicy,
  FeishuRefusal
} from '../../shared/bots/feishu-local'
import type { FeishuProfile } from './feishu-cli'
import { binding, type Binding } from './feishu-binding'
import { FeishuDmRoute } from './feishu-message'
import { readFeishuDmAllowlist, readFeishuGroupPolicy } from './feishu-policy'
import { FEISHU_MAX_REFUSALS_PER_ACCOUNT, FEISHU_RECORD_MAX_AGE_MS } from './feishu-resource-limits'

export type FeishuReservation =
  | (FeishuProfile & { dmAllowlist?: FeishuDmAllowlist })
  | {
      appId: string
      sealedSecret: string
      dmAllowlist?: FeishuDmAllowlist
      group?: FeishuGroupPolicy
      awaitingPair?: boolean
    }

export function readFeishuBindings(db: Database.Database, scope: string): Binding[] {
  return db
    .prepare(
      'SELECT account,bot,CASE WHEN sealed_secret IS NULL THEN profile END AS profile,app,owner,chat,pairedAt,dm_allowlist,group_policy,awaiting_pair FROM bindings WHERE scope=?'
    )
    .all(scope)
    .map((row) =>
      binding.parse({
        ...row,
        ...(row.awaiting_pair ? { awaitingPair: true } : {}),
        dmAllowlist: readFeishuDmAllowlist(row.dm_allowlist),
        ...(typeof row.group_policy === 'string'
          ? (() => {
              const group = readFeishuGroupPolicy(row.group_policy)
              return group ? { group } : {}
            })()
          : {})
      })
    )
}

export function reserveFeishuBinding(
  db: Database.Database,
  scope: string,
  bot: string,
  setup: FeishuReservation
): Binding {
  const sealed = 'sealedSecret' in setup ? setup.sealedSecret : null
  if (sealed === '') {
    throw new Error('Missing sealed Feishu credential')
  }
  const awaitingPair = 'awaitingPair' in setup && setup.awaitingPair === true
  const b = {
    account: `local-feishu/${randomUUID()}`,
    bot,
    profile: 'name' in setup ? setup.name : null,
    app: setup.appId,
    owner: null,
    chat: null,
    pairedAt: null,
    dmAllowlist: setup.dmAllowlist ?? [],
    ...(awaitingPair ? { awaitingPair: true } : {}),
    ...('group' in setup && setup.group ? { group: setup.group } : {})
  }
  db.prepare(
    'INSERT INTO bindings(account,scope,bot,profile,app,sealed_secret,dm_allowlist,group_policy,awaiting_pair) VALUES(?,?,?,?,?,?,?,?,?)'
  ).run(
    b.account,
    scope,
    bot,
    b.profile ?? b.app,
    b.app,
    sealed,
    JSON.stringify(b.dmAllowlist),
    b.group ? JSON.stringify(b.group) : null,
    awaitingPair ? 1 : 0
  )
  return b
}

export function updateFeishuRules(
  db: Database.Database,
  account: string,
  dmAllowlist: string[],
  group: Binding['group'] | undefined
): void {
  const { changes } = db
    .prepare('UPDATE bindings SET dm_allowlist=?,group_policy=? WHERE account=?')
    .run(JSON.stringify(dmAllowlist), group ? JSON.stringify(group) : null, account)
  if (changes !== 1) {
    throw new Error('The Feishu connection is unavailable')
  }
}

export function readFeishuRefusal(db: Database.Database, account: string): FeishuRefusal | null {
  const row = db
    .prepare('SELECT kind,id,at FROM refusals WHERE account=? ORDER BY at DESC LIMIT 1')
    .get(account)
  const parsed = z
    .object({
      kind: z.enum(['dm', 'group', 'group-sender']),
      id: z.string().min(1).max(128),
      at: z.number().int().nonnegative()
    })
    .safeParse(row)
  return parsed.success ? parsed.data : null
}

export function recordFeishuRefusal(
  db: Database.Database,
  account: string,
  refusal: FeishuRefusal
): boolean {
  const previous = db
    .prepare('SELECT at FROM refusals WHERE account=? AND kind=? AND id=?')
    .get(account, refusal.kind, refusal.id)
  if (previous && refusal.at >= Number(previous.at) && refusal.at - Number(previous.at) < 60_000) {
    return false
  }
  db.prepare('DELETE FROM refusals WHERE account=? AND at<=?').run(
    account,
    refusal.at - FEISHU_RECORD_MAX_AGE_MS
  )
  db.prepare(
    `INSERT INTO refusals(account,kind,id,at) VALUES(?,?,?,?)
      ON CONFLICT(account,kind,id) DO UPDATE SET at=excluded.at`
  ).run(account, refusal.kind, refusal.id, refusal.at)
  db.prepare(
    'DELETE FROM refusals WHERE account=? AND rowid NOT IN (SELECT rowid FROM refusals WHERE account=? ORDER BY at DESC,rowid DESC LIMIT ?)'
  ).run(account, account, FEISHU_MAX_REFUSALS_PER_ACCOUNT)
  return true
}

export function clearFeishuRefusal(db: Database.Database, account: string): void {
  db.prepare('DELETE FROM refusals WHERE account=?').run(account)
}

export function claimLegacyFeishuDm(
  db: Database.Database,
  account: string,
  mid: string,
  chatId: string,
  sender: string
): FeishuDmRoute {
  const existing = db
    .prepare('SELECT dm_route FROM inbox WHERE account=? AND mid=?')
    .get(account, mid)?.dm_route
  if (typeof existing === 'string') {
    return FeishuDmRoute.parse(JSON.parse(existing))
  }
  const route = FeishuDmRoute.parse({ chatId, sender })
  db.prepare('UPDATE inbox SET dm_route=? WHERE account=? AND mid=? AND dm_route IS NULL').run(
    JSON.stringify(route),
    account,
    mid
  )
  return route
}
