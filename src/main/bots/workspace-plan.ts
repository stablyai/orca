import type { BotGroupMessage } from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import { catalog } from './bot-group-workspace-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { WorkspaceExecution } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-authority'
import { realpath, stat } from 'node:fs/promises'

type CatalogFolder = { id: string; name: string; path: string }

/** Compute a shortest distinguishing label when multiple visible folders share the same name. */
export function formatWorkspaceDistinctLabel(
  visible: readonly CatalogFolder[],
  row: CatalogFolder
): string {
  const norm = (s: string) => s.trim().normalize().toLowerCase()
  const parts = (p: string) => p.split(/[\\/]/).filter(Boolean).slice(0, -1)
  const others = visible.filter((f) => f.id !== row.id && norm(f.name) === norm(row.name))
  if (!others.length) {
    return row.name
  }
  const rowParents = parts(row.path)
  const otherParents = others.map((f) => parts(f.path))
  for (let n = 1; n <= rowParents.length; n++) {
    const suffix = rowParents.slice(-n).join('/')
    if (!otherParents.some((op) => op.slice(-n).join('/').toLowerCase() === suffix.toLowerCase())) {
      return `${row.name} (${suffix})`
    }
  }
  const tail = rowParents.join('/') || '/'
  return `${row.name} (${tail})`
}

/** Verify host-recorded actual execution directory against BOTH visible catalog whitelist,
 * opened session/operation provenance, AND physical filesystem device+inode identity.
 * Never falls back to raw path tail segments when outside the visible whitelist. */
async function verifyActualLaunchDirectory(
  groups: BotGroupRuntime,
  route: WorkspaceExecution,
  messageId: string,
  operationId: string,
  visible: readonly CatalogFolder[]
): Promise<{ verified: true; label: string } | { verified: false; label: undefined }> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { verified: false, label: undefined }
  }
  const store = host.deps.store
  if (
    store.isSessionUnreadable(route.sessionId) ||
    store.deletedChats.hasSession(route.sessionId)
  ) {
    return { verified: false, label: undefined }
  }
  // Session must actually have opened (not still sitting unopened) and operation must belong to this message.
  const unopened = groups.db.db
    .prepare('SELECT 1 FROM bot_workspace_unopened WHERE session_id=?')
    .get(route.sessionId)
  if (unopened) {
    return { verified: false, label: undefined }
  }
  const opBound = groups.db.db
    .prepare('SELECT 1 FROM bot_group_operations WHERE operation_id=? AND message_id=?')
    .get(operationId, messageId)
  if (!opBound) {
    return { verified: false, label: undefined }
  }
  const record = store.getRecord(route.sessionId)
  const launchDir = record?.launchDirectory
  if (!launchDir) {
    return { verified: false, label: undefined }
  }
  // Strict visible-catalog whitelist only: never disclose tail segments of out-of-whitelist private paths.
  const matched = visible.find((f) => f.path === launchDir && !/[\\/]/.test(f.name))
  if (!matched) {
    return { verified: false, label: undefined }
  }
  try {
    if ((await realpath(launchDir)) !== launchDir) {
      return { verified: false, label: undefined }
    }
    const stats = await stat(launchDir, { bigint: true })
    if (!stats.isDirectory()) {
      return { verified: false, label: undefined }
    }
    // If launchDir targets the frozen route path, its physical device+inode MUST still match the frozen target.
    if (
      launchDir === route.target.path &&
      (String(stats.dev) !== route.target.device || String(stats.ino) !== route.target.inode)
    ) {
      return { verified: false, label: undefined }
    }
    // Read-only verification against launch-moment dev/ino (recorded at launch time; zero lazy write on read).
    const devStr = String(stats.dev)
    const inoStr = String(stats.ino)
    const recorded = groups.db.db
      .prepare('SELECT path, device, inode FROM bot_workspace_launch_entities WHERE session_id=?')
      .get(route.sessionId)
    if (recorded) {
      if (
        String(recorded.path) !== launchDir ||
        String(recorded.device) !== devStr ||
        String(recorded.inode) !== inoStr
      ) {
        return { verified: false, label: undefined }
      }
    } else if (launchDir !== route.target.path) {
      return { verified: false, label: undefined }
    }
    return { verified: true, label: formatWorkspaceDistinctLabel(visible, matched) }
  } catch {
    return { verified: false, label: undefined }
  }
}

export async function plannedGroupMessages(
  groups: BotGroupRuntime,
  messages: readonly BotGroupMessage[]
) {
  if (!messages.some((m) => m.turns.some((t) => t.workspaceStopSeat))) {
    return [...messages]
  }
  let visible: ReturnType<typeof catalog> = []
  try {
    visible = catalog(groups)
  } catch {
    return [...messages]
  }
  return Promise.all(
    messages.map(async (message) => ({
      ...message,
      turns: await Promise.all(
        message.turns.map(async (turn) => {
          if (!turn.workspaceStopSeat) {
            return turn
          }
          const route = groups.db.getWorkspaceSession(turn.sessionId)
          if (
            !route ||
            route.groupId !== message.groupId ||
            route.roomId !== (message.threadId ?? message.groupId) ||
            route.botId !== turn.botId
          ) {
            return turn
          }
          const deliveryPending = !!groups.db.db
            .prepare(
              "SELECT 1 FROM bot_workspace_receipts WHERE operation=? AND session_id=? AND status='pending'"
            )
            .get(turn.operationId, turn.sessionId)
          const hasPendingWork =
            !turn.reply &&
            !turn.error &&
            !turn.revoked &&
            !deliveryPending &&
            Boolean(
              groups.db.db
                .prepare(
                  `SELECT 1 FROM bot_group_pending WHERE operation_id=?
               UNION ALL SELECT 1 FROM bot_workspace_resume WHERE op=? LIMIT 1`
                )
                .get(turn.operationId, turn.operationId)
            )
          const actual = await verifyActualLaunchDirectory(
            groups,
            route,
            message.id,
            turn.operationId,
            visible
          )
          const row = visible.find((f) => f.id === route.target.id && f.path === route.target.path)
          let planLabel: string | undefined
          if (row && !/[\\/]/.test(row.name)) {
            const stats = await stat(row.path, { bigint: true }).catch(() => null)
            const match =
              stats &&
              String(stats.dev) === route.target.device &&
              String(stats.ino) === route.target.inode
            if (match) {
              planLabel = formatWorkspaceDistinctLabel(visible, row)
            }
          }
          const resumeContext = turn.workspaceResumeAvailable
            ? {
                ...(planLabel ? { originalWorkspace: planLabel } : {}),
                currentPermission: 'write-ask'
              }
            : undefined
          return {
            ...turn,
            workspacePlan: planLabel,
            workspaceActual: actual.label,
            workspaceActualVerified: actual.verified,
            workspaceDeliveryPending: deliveryPending,
            workspaceExecutionPending: hasPendingWork,
            ...(resumeContext ? { workspaceResumeContext: resumeContext } : {})
          }
        })
      )
    }))
  )
}
