// Schema only: nothing reads or writes these yet. See docs/quibo/MULTI-OWNER.md.

/** Opaque and stable per person, on every device they use. */
export type OwnerId = string

export type Visibility = 'private' | 'project'

/** A ticket without one belongs to the local owner and is private. */
export type TicketSharing = {
  /** The project or workspace name, as in session sync. */
  project: string
  ticket: string
  /** The only owner allowed to change this record. */
  ownerId: OwnerId
  visibility: Visibility
  changedAt: string
}

export type Presence = {
  project: string
  ownerId: OwnerId
  deviceId: string
  /** Null while in the project with no shared ticket open. */
  ticket: string | null
  /** Server time of the last heartbeat. */
  seenAt: string
}

/** Another owner's ticket is read-only; `viewers` holds only live presence. */
export type SharedTicketView = TicketSharing & {
  readOnly: boolean
  viewers: Presence[]
}
