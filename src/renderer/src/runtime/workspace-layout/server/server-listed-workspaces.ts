// A server's gated workspaces the window shows only as terminal rows (never opened here): never
// view-reported, never saved.

import { setListedServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-listed-server-workspace-set'

export function createServerListedWorkspaces(environmentId: string) {
  let listed: ReadonlySet<string> = new Set()
  let reported: {
    gated: ReadonlySet<string>
    listed: ReadonlySet<string>
    keys: Set<string>
  } | null = null
  const set = (keys: ReadonlySet<string>): void => {
    listed = keys
    setListedServerWorkspaces(environmentId, keys)
  }
  return {
    /** The frame sync's own set changed. */
    onChange: (keys: ReadonlySet<string>): void => set(new Set(keys)),
    /** Only gated workspaces stay listed: the mirror shows the rest. */
    gate: (gated: ReadonlySet<string>): void => {
      if ([...listed].some((key) => !gated.has(key))) {
        set(new Set([...listed].filter((key) => gated.has(key))))
      }
    },
    /** The gated workspaces the window draws: only their views go to the server. */
    reported: (gated: ReadonlySet<string>): ReadonlySet<string> => {
      if (reported?.gated !== gated || reported.listed !== listed) {
        reported = { gated, listed, keys: new Set([...gated].filter((key) => !listed.has(key))) }
      }
      return reported.keys
    }
  }
}
