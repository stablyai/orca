// The director's census read (POST /__admin/inspect), on the host's own store: does this object
// hold an assignment row for the host, at which epoch, for the expected user, on this cell, and is
// it frozen for a move away. Read-only: it never freezes, fences, assigns or indexes. The answer
// names no user: the caller sends the user it expects and learns only whether the row matches.
import type { InspectBody, InspectResult } from './admin'
import type { ObjectStore } from './object-store'

export function inspectHost(store: ObjectStore, cellId: string, body: InspectBody): InspectResult {
  const assignment = store.assignment()
  if (!assignment || assignment.relayHostId !== body.relayHostId) {
    return { outcome: 'none' }
  }
  return {
    outcome: 'assigned',
    sameUser: assignment.userId === body.userId,
    onThisCell: assignment.cellId === cellId,
    frozen: store.frozen(),
    assignmentEpoch: assignment.assignmentEpoch
  }
}
