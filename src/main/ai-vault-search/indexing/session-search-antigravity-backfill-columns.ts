import { antigravitySessionOrigin } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type { AntigravityScanTitles } from '../../ai-vault/scanners/antigravity/antigravity-workspace-scan'
import type { AntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import {
  antigravityCachePath,
  antigravitySummariesDbPath
} from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import { isAntigravitySessionSlotHistoryPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import {
  backfillAntigravityRows,
  type AntigravityBackfillCandidateIds,
  type AntigravityBackfillPass
} from './session-search-antigravity-backfill'
import {
  comparePostCompleteCursor,
  historyFingerprintFromWorkspaceFingerprint
} from './session-search-antigravity-backfill-cursor'
import {
  antigravityAcpWorkspaceFingerprint,
  antigravityWorkspaceFingerprint,
  statFingerprint,
  type AntigravityWorkspaceSearchCache
} from './session-search-antigravity-workspace-cache'

export function backfillAntigravitySessionCwds(
  args: AntigravityBackfillPass & {
    createResolver: (candidateIds: AntigravityBackfillCandidateIds) => AntigravityWorkspaceResolver
  }
): Promise<{ outOfTime: boolean }> {
  return backfillAntigravityRows({
    ...args,
    column: 'cwd',
    includeRow: (row) => row.cwdMissing === true,
    openRoot: (historyPath, items, candidateIds) => {
      const isAcpRoot = items.some(
        (item) => antigravitySessionOrigin(item.path) === 'antigravity-acp'
      )
      const resolver = args.createResolver(candidateIds)
      return {
        fingerprint: () =>
          isAcpRoot
            ? antigravityAcpWorkspaceFingerprint(historyPath, args.signal)
            : antigravityWorkspaceFingerprint(historyPath, args.signal),
        read: async (item, state) => {
          const historyFingerprint = historyFingerprintFromWorkspaceFingerprint(state.fingerprint)
          const allowOpeningPromptRead =
            !isAcpRoot &&
            !(
              state.promptCheckedHistoryFingerprint === historyFingerprint &&
              state.promptCheckedMaxCursor !== null &&
              state.promptCheckedMaxCursor !== undefined &&
              comparePostCompleteCursor(item, state.promptCheckedMaxCursor) <= 0
            )
          const enriched = await resolver.enrich(
            {
              agent: 'antigravity',
              sessionId: item.sessionId,
              filePath: item.path,
              cwd: null
            },
            historyPath,
            allowOpeningPromptRead ? { allowOpeningPromptRead: true } : undefined
          )
          return enriched.cwd
        }
      }
    }
  })
}

/** A `/resume` rename writes only Antigravity's metadata, so indexed titles go stale on their own. */
export function backfillAntigravitySessionTitles(
  args: Omit<AntigravityBackfillPass, 'cache' | 'sawTransientFailure' | 'sawSummaryFailure'> & {
    titles: AntigravityScanTitles
    cache?: AntigravityWorkspaceSearchCache
  }
): Promise<{ outOfTime: boolean }> {
  const { titles } = args
  return backfillAntigravityRows({
    ...args,
    cache: args.cache?.titleProgress,
    sawTransientFailure: titles.sawTransientFailure,
    sawSummaryFailure: titles.sawSummaryFailure,
    column: 'title',
    includeRow: (row) => typeof row.title === 'string',
    openRoot: (historyPath, _items, candidateIds) => {
      const dbPath = antigravitySummariesDbPath(historyPath)
      const lookupTitle = titles.createLookup(candidateIds)
      return {
        fingerprint: async () => {
          const summary = await titles.summaryFingerprint(dbPath)
          if (summary === null || isAntigravitySessionSlotHistoryPath(historyPath)) {
            return summary
          }
          const metadataPath = antigravityCachePath(historyPath, 'conversation_metadata.json')
          const metadata = await statFingerprint([metadataPath], undefined, args.signal)
          return metadata === null ? null : `${metadata}|${summary}`
        },
        read: async ({ path, sessionId }) => {
          const title = await lookupTitle(sessionId, historyPath)
          // An unreadable database falls back to the JSON title, which may predate the rename.
          const usable = !titles.sawSummaryFailure(dbPath) && title !== args.rows.get(path)?.title
          return usable ? title : null
        }
      }
    }
  })
}
