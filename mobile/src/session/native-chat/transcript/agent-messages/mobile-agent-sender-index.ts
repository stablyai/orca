import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'
import {
  HostPartDraft,
  merge,
  wholeHostRowsFor,
  type HostPart,
  type LocatedRows
} from '../../../../../../src/shared/orchestration/mailbox/agent-sender-host-part'
import type { AgentSenderPublications } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-publication-patch'

export type MobileLocatedAgentSender = AgentSenderAssociation & {
  host: string
  hostPaneKey: string
}

type Located = MobileLocatedAgentSender | null
type MobileLocatedRows = LocatedRows<MobileLocatedAgentSender> & { host: string }
type BuiltPart = {
  host: string
  scopes: Record<string, AgentSenderPublication>
  part: HostPart<MobileLocatedAgentSender>
}
export type MobileSenderIndex = {
  parts: ReadonlyMap<string, HostPart<MobileLocatedAgentSender>>
  results: Map<string, Located | undefined>
}

export const mobileSenderPairKey = (a: string, b: string) => JSON.stringify([a, b])

export function sameMobileAgentSenderLocation(
  a: Located | undefined,
  b: Located | undefined
): boolean {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.identity === b.identity &&
      a.paneKey === b.paneKey &&
      a.worktreeId === b.worktreeId &&
      a.sessionId === b.sessionId &&
      a.dispatchActor === b.dispatchActor &&
      a.host === b.host &&
      a.hostPaneKey === b.hostPaneKey
    )
  )
}

export function isAgentSenderPublication(value: unknown): value is AgentSenderPublication {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('associations' in value) ||
    !('principals' in value) ||
    !('attachments' in value) ||
    !('revision' in value)
  ) {
    return false
  }
  const { associations, principals, attachments, revision } = value
  return (
    Array.isArray(associations) &&
    Array.isArray(principals) &&
    Array.isArray(attachments) &&
    typeof revision === 'object' &&
    revision !== null &&
    'epoch' in revision &&
    'revision' in revision &&
    typeof revision.epoch === 'string' &&
    typeof revision.revision === 'number'
  )
}

export function createMobileAgentSenderIndexCache() {
  const locatedRows = new WeakMap<AgentSenderPublication, MobileLocatedRows>()
  const hostParts = new WeakMap<object, BuiltPart>()
  const latestParts = new Map<string, BuiltPart>()
  const indexes = new WeakMap<object, MobileSenderIndex>()
  let joins = 0

  function locate(publication: AgentSenderPublication, host: string): MobileLocatedRows {
    const cached = locatedRows.get(publication)
    if (cached?.host === host) {
      return cached
    }
    const place = (row: AgentSenderAssociation): MobileLocatedAgentSender => {
      joins++
      return { ...row, host, hostPaneKey: row.paneKey }
    }
    const peer = publication.peerFingerprint
    const rows: MobileLocatedRows = {
      host,
      associations: publication.associations.map(place),
      attachments: peer
        ? publication.attachments.map((row) => [
            mobileSenderPairKey(peer, row.homePeerFingerprint),
            place(row)
          ])
        : []
    }
    locatedRows.set(publication, rows)
    return rows
  }

  function builtHostPart(
    host: string,
    scopes: Record<string, AgentSenderPublication>
  ): HostPart<MobileLocatedAgentSender> {
    const draft = new HostPartDraft<MobileLocatedAgentSender>(undefined, () => joins++)
    const whole = scopes['*']
    if (whole) {
      draft.rows(locate(whole, host), 1, (row) => !Object.hasOwn(scopes, row.worktreeId))
      draft.publicationPrincipals(whole, 1)
    }
    for (const [id, publication] of Object.entries(scopes)) {
      if (id !== '*') {
        draft.rows(locate(publication, host), 1)
        draft.publicationPrincipals(publication, 1)
      }
    }
    return draft.finish()
  }

  function editedHostPart(
    host: string,
    previous: BuiltPart,
    scopes: Record<string, AgentSenderPublication>
  ): HostPart<MobileLocatedAgentSender> {
    const draft = new HostPartDraft<MobileLocatedAgentSender>(previous.part, () => joins++)
    const whole = scopes['*']
    const wholeRows = whole && locate(whole, host)
    const ids = new Set([...Object.keys(previous.scopes), ...Object.keys(scopes)])
    ids.delete('*')
    for (const id of ids) {
      const before = previous.scopes[id]
      const after = scopes[id]
      if (before === after) {
        continue
      }
      if (before) {
        draft.rows(locate(before, host), -1)
        draft.publicationPrincipals(before, -1)
      } else if (wholeRows) {
        draft.rows(wholeHostRowsFor(wholeRows, id), -1)
      }
      if (after) {
        draft.rows(locate(after, host), 1)
        draft.publicationPrincipals(after, 1)
      } else if (wholeRows) {
        draft.rows(wholeHostRowsFor(wholeRows, id), 1)
      }
    }
    return draft.finish()
  }

  function hostPart(
    host: string,
    scopes: Record<string, AgentSenderPublication>
  ): HostPart<MobileLocatedAgentSender> {
    const cached = hostParts.get(scopes)
    if (cached?.host === host) {
      return cached.part
    }
    const previous = latestParts.get(host)
    const part =
      previous && previous.scopes['*'] === scopes['*']
        ? editedHostPart(host, previous, scopes)
        : builtHostPart(host, scopes)
    const built = { host, scopes, part }
    hostParts.set(scopes, built)
    latestParts.set(host, built)
    return part
  }

  return {
    forPublications(source: AgentSenderPublications): MobileSenderIndex {
      const cached = indexes.get(source)
      if (cached) {
        return cached
      }
      const parts = new Map(
        Object.entries(source).map(([host, scopes]) => [host, hostPart(host, scopes)])
      )
      for (const host of latestParts.keys()) {
        if (!parts.has(host)) {
          latestParts.delete(host)
        }
      }
      const index: MobileSenderIndex = { parts, results: new Map() }
      indexes.set(source, index)
      return index
    },
    lookup(index: MobileSenderIndex, host: string, identity: string): Located | undefined {
      const id = mobileSenderPairKey(host, identity)
      if (!index.results.has(id)) {
        const part = index.parts.get(host)
        let value = part?.identities.get(identity)
        for (const principal of part?.principals.keys() ?? []) {
          for (const executing of index.parts.values()) {
            value = merge(value, executing.attachments.get(principal)?.get(identity))
          }
        }
        index.results.set(id, value)
      }
      return index.results.get(id)
    },
    workForTest(): { joins: number } {
      return { joins }
    },
    resetForTest(): void {
      latestParts.clear()
      joins = 0
    }
  }
}
