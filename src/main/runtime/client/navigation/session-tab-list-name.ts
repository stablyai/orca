import {
  isTeammateTabList,
  type TabOwner,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'

/** A workspace's tab list: the host's (everyone's but teammates' in their own Home), or one teammate's. */
export type SessionTabListName = 'host' | TeammateTabListKey

export function sessionTabListName(owner: TabOwner): SessionTabListName {
  return isTeammateTabList(owner) ? owner : 'host'
}
