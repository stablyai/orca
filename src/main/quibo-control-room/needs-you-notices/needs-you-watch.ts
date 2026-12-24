import { engineRpc } from '../engine-http-client'
import { EngineApprovalsSchema, EngineTicketsSchema } from '../engine-records'
import { listConfiguredOrgs, readOrgEngineToken, type ConfiguredQuiboOrg } from '../org-registry'
import { watchQuiboOrgChanges } from '../watch-org-changes'
import { needsYouItems, newNeedsYou, type NeedsYouItem } from './needs-you-news'

type OnNews = (orgName: string, news: readonly NeedsYouItem[]) => void

const READ_MS = 6_000

async function readItems(org: ConfiguredQuiboOrg): Promise<NeedsYouItem[] | null> {
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return null
  }
  const [tickets, approvals] = await Promise.all([
    engineRpc(org.engineUrl, token, 'tickets.list', EngineTicketsSchema, [], READ_MS),
    engineRpc(org.engineUrl, token, 'approvals.list', EngineApprovalsSchema, [], READ_MS)
  ])
  return needsYouItems(tickets, approvals)
}

/** Reads after a change, never twice at once: changes during a read lead to one more read. */
function newsReader(org: ConfiguredQuiboOrg, onNews: OnNews, signal: AbortSignal): () => void {
  let seen: ReadonlySet<string> | null = null
  let reading = false
  let again = false
  const read = async (): Promise<void> => {
    if (reading) {
      again = true
      return
    }
    reading = true
    do {
      again = false
      // Why: after a failed read the last look stands, so what came up meanwhile is still news later.
      const items = await readItems(org).catch(() => null)
      if (items && !signal.aborted) {
        const news = newNeedsYou(seen, items)
        seen = new Set(items.map(({ ticketId }) => ticketId))
        if (news.length > 0) {
          onNews(org.name, news)
        }
      }
    } while (again && !signal.aborted)
    reading = false
  }
  return () => void read()
}

/** Follows every organisation saved on this computer; `refresh` picks up added and removed ones. */
export function createNeedsYouWatch(onNews: OnNews, userDataPath?: string) {
  const watched = new Map<string, AbortController>()
  const keyOf = ({ name, engineUrl, engineTokenFile }: ConfiguredQuiboOrg): string =>
    JSON.stringify([name, engineUrl, engineTokenFile])
  const stop = (): void => {
    watched.forEach((controller) => controller.abort())
    watched.clear()
  }
  const refresh = async (): Promise<void> => {
    const orgs = new Map(
      (await listConfiguredOrgs(userDataPath)).map((org) => [keyOf(org), org] as const)
    )
    for (const [key, controller] of watched) {
      if (!orgs.has(key)) {
        controller.abort()
        watched.delete(key)
      }
    }
    for (const [key, org] of orgs) {
      if (!watched.has(key)) {
        const controller = new AbortController()
        watched.set(key, controller)
        const read = newsReader(org, onNews, controller.signal)
        void watchQuiboOrgChanges(org.name, read, controller.signal, userDataPath)
          .catch(() => {})
          .finally(() => {
            if (watched.get(key) === controller) {
              watched.delete(key)
            }
          })
      }
    }
  }
  return { refresh, stop }
}
