import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { DesktopTree } from './desktop-tree'
import type { Layout } from './desktop-layout'

export function branchKeys(tree: DesktopTree, key: string) {
  const keys = [key]
  for (const current of keys) {
    keys.push(...(tree.children.get(current) ?? []))
  }
  return keys
}

export type ForkPoint = {
  sessionId: string
  title?: string
  throughItemId: string | null
  version: string
}

export async function inspectBranch(workspace: string, keys: string[]) {
  const ids = keys.map((k) => chatPaneKeySessionId(k) ?? '')
  const result = await window.api.aiVault.desktopForkPoints?.(workspace, ids)
  if (!result || result.length !== ids.length || result.some((p, i) => p.sessionId !== ids[i])) {
    throw new Error('Unavailable sessions')
  }
  return result
}

export async function copyBranch(
  layout: Layout,
  project: string,
  points: ForkPoint[],
  inspect: () => Promise<ForkPoint[]>,
  fork: (source: { sessionId: string; throughItemId: string }) => Promise<string>
) {
  const check = async () => {
    const current = await inspect()
    if (
      !points.length ||
      current.length !== points.length ||
      current.some(
        (p, i) =>
          !p.throughItemId ||
          p.sessionId !== points[i].sessionId ||
          p.version !== points[i].version ||
          p.throughItemId !== points[i].throughItemId
      )
    ) {
      throw new Error('Session changed')
    }
  }
  await check()
  const copies = new Set<string>()
  const items = new Map(layout.items)
  const sources = new Set(points.map((p) => p.sessionId))
  for (const { sessionId, throughItemId } of points) {
    if (!throughItemId) {
      throw new Error('Missing fork boundary')
    }
    const copy = await fork({ sessionId, throughItemId })
    if (!copy || sources.has(copy) || copies.has(copy)) {
      throw new Error('Invalid fork')
    }
    copies.add(copy)
    items.set(chatPaneKey(copy), { project })
  }
  await check()
  for (const id of sources) {
    const key = chatPaneKey(id)
    items.set(key, { ...items.get(key), archived: true })
  }
  return { ...layout, items }
}

export async function forkLocalChat(
  workspace: string,
  forkFrom: { sessionId: string; throughItemId: string }
) {
  const { startStructuredAgentLaunch } =
    await import('@/lib/agent-session/launch/structured-agent-session-launch')
  const { captureStructuredLaunchSurfaceAddress } =
    await import('@/lib/agent-session/launch/structured-agent-session-launch-surface')
  const launch = startStructuredAgentLaunch(workspace, 'claude', {
    requestId: createNonSecureContextUuid(),
    executionHostId: 'local',
    activate: false,
    forkFrom,
    surfaceAddress: captureStructuredLaunchSurfaceAddress(workspace)
  })
  await launch.launchResult
  return launch.sessionId
}
