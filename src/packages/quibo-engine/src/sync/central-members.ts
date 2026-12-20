import type { Database, EngineContext, MemberService } from '../contracts'
import { createEventStore, createMemberService } from '../tickets'
import { syncDatabases } from '.'

/** Members and projects only change in the central database; the local copy reads them. */
export function createCentralMemberService(
  context: EngineContext,
  central: Database
): MemberService {
  const centralContext = { ...context, db: central }
  centralContext.events = createEventStore(centralContext)
  const remote = createMemberService(centralContext)
  const local = createMemberService(context)
  const thenCopy = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work
    // The change is made; the periodic sync copies it if this attempt cannot.
    await syncDatabases(context.db, central).catch(() => undefined)
    return result
  }
  return {
    list: local.list,
    projects: local.projects,
    add: (actor, name, role) => thenCopy(remote.add(actor, name, role)),
    setRole: (actor, memberId, role) => thenCopy(remote.setRole(actor, memberId, role)),
    remove: (actor, memberId) => thenCopy(remote.remove(actor, memberId)),
    createLogin: (actor, memberId, options) =>
      thenCopy(remote.createLogin(actor, memberId, options)),
    addProject: (actor, project) => thenCopy(remote.addProject(actor, project))
  }
}
