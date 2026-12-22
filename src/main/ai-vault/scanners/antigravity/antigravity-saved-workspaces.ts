import { homedir } from 'node:os'
import { join } from 'node:path'
import { agyProfileRoutingEnabled } from '../../../../shared/shell/launch/agents/agy-shell-function'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  antigravityProfileAppDataDir,
  requireAntigravityProfile
} from '../../../antigravity/profiles/antigravity-profile-paths'
import { indexAntigravityHistory } from './antigravity-history-prompt'
import { readLocalAntigravityHistory } from './session-scanner-antigravity-history'
import type { AntigravitySummaryBatchReader } from './session-scanner-antigravity-summaries-lookup'

async function savedIndexes(signal?: AbortSignal) {
  const { profileAccounts } =
    await import('../../../antigravity/profiles/antigravity-profile-accounts')
  const data = getProfileUserDataPath()
  const state = await profileAccounts(data).load()
  const indexes: { db: string; byId: Map<string, string | null> }[] = []
  for (const account of state?.accounts ?? []) {
    signal?.throwIfAborted()
    if (account.retiring || account.pending) {
      continue
    }
    const profile = await requireAntigravityProfile(data, account.id, homedir()).catch(() => null)
    if (!profile) {
      continue
    }
    const app = antigravityProfileAppDataDir(profile)
    const history = await readLocalAntigravityHistory(join(app, 'history.jsonl'), signal)
    indexes.push({
      db: join(app, 'conversation_summaries.db'),
      byId: indexAntigravityHistory(history).byId
    })
  }
  return indexes
}

/** Terminal transcripts are shared, but agy indexes their folders beside each login. */
export function withSavedAgyWorkspaces(
  read: AntigravitySummaryBatchReader,
  signal?: AbortSignal
): AntigravitySummaryBatchReader {
  if (!agyProfileRoutingEnabled()) {
    return read
  }
  const shared = join(homedir(), '.gemini', 'antigravity-cli', 'conversation_summaries.db')
  let indexes: ReturnType<typeof savedIndexes> | undefined
  return async (db, ids) => {
    const primary = await read(db, ids)
    if (db !== shared || ids.every((id) => primary?.has(id))) {
      return primary
    }
    indexes ??= savedIndexes(signal).catch(() => {
      signal?.throwIfAborted()
      return []
    })
    const result = new Map(primary)
    for (const { db: source, byId } of await indexes) {
      const missing: string[] = []
      for (const id of ids) {
        if (result.has(id)) {
          continue
        }
        const cwd = byId.get(id)
        if (cwd) {
          result.set(id, cwd)
        } else {
          missing.push(id)
        }
      }
      if (missing.length) {
        for (const [id, cwd] of (await read(source, missing)) ?? []) {
          result.set(id, cwd)
        }
      }
      if (result.size === ids.length) {
        break
      }
    }
    return result
  }
}
