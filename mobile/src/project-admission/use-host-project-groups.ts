import { useEffect, useState } from 'react'
import type { ProjectGroup } from '../../../src/shared/project/groups/project-group-types'
import { hostProjectGroupsRead } from '../worktree/project-sections/project-sections-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

/** A project group on a computer that takes projects from the phone, with the folder its workspaces open. */
export type HostProjectGroup = { key: string; group: ProjectGroup; host: ProjectAdmissionHost }

/** Each admitting computer's folder-backed groups: only those can make a folder workspace, as on the desktop. */
export function useHostProjectGroups(
  hosts: readonly ProjectAdmissionHost[],
  active: boolean
): HostProjectGroup[] {
  const [groups, setGroups] = useState<{
    hosts: readonly ProjectAdmissionHost[]
    list: HostProjectGroup[]
  }>({ hosts: [], list: [] })
  useEffect(() => {
    if (!active || hosts.length === 0) {
      return
    }
    let live = true
    void Promise.all(
      hosts.map(async (host) => {
        const verdict = await hostProjectGroupsRead
          .request(host.client)
          .then((reply) => hostProjectGroupsRead.interpret(reply))
          .catch(() => null)
        const listed = verdict?.accepted ? verdict.value : []
        return listed
          .filter((group) => group.parentPath)
          .map((group) => ({ key: `${host.key}:${group.id}`, group, host }))
      })
    ).then((perHost) => {
      if (live) {
        setGroups({ hosts, list: perHost.flat() })
      }
    })
    return () => {
      live = false
    }
  }, [active, hosts])
  // While a changed host list rereads, groups on hosts still offered stay, so a picked group doesn't blink out.
  return groups.hosts === hosts
    ? groups.list
    : groups.list.filter((entry) =>
        hosts.some((host) => host.key === entry.host.key && host.client === entry.host.client)
      )
}
