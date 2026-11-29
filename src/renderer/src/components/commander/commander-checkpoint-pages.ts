import type {
  CommanderAccount,
  CommanderMemoryApi,
  CommanderMemorySummary,
  CommanderMemoryRevision
} from '../../../../shared/commander/memory-contract'

type CheckpointPage = { pageId: string; summary?: CommanderMemorySummary }
type Reader = Pick<CommanderMemoryApi, 'index' | 'get'>

async function checkpointId(device: string, project: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([device, project]))
  )
  return `checkpoint-${Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')}`
}

export async function findCheckpointPages(
  api: Reader,
  account: CommanderAccount,
  device: string,
  projects: string[]
): Promise<Map<string, CheckpointPage>> {
  const found = new Map<string, CheckpointPage>()
  for (let i = 0; i < projects.length; i += 50) {
    const batch = projects.slice(i, i + 50)
    const ids = await Promise.all(batch.map((project) => checkpointId(device, project)))
    const { pages } = await api.index(account, {
      ids,
      includeDeleted: true,
      includeProjects: false
    })
    const summaries = new Map(pages.map((page) => [page.pageId, page]))
    batch.forEach((project, at) => {
      const pageId = ids[at]!
      found.set(project, { pageId, summary: summaries.get(pageId) })
    })
  }
  return found
}

function isProtected(page: CommanderMemorySummary): boolean {
  return page.deleted || page.actor.type !== 'commander' || page.actor.id !== 'orca-checkpoint'
}

export async function readCheckpointPage(
  api: Reader,
  account: CommanderAccount,
  { pageId, summary }: CheckpointPage
): Promise<CommanderMemoryRevision | 'protected' | null> {
  if (!summary) {
    return null
  }
  if (isProtected(summary)) {
    return 'protected'
  }
  // Fetch only the head; the actor or deletion state may have changed since the index read.
  const { page } = await api.get(account, pageId, 1)
  return isProtected(page) ? 'protected' : page
}
