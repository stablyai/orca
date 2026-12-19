# Multi-owner state (schema)

Read-only sharing of tickets between several owners of one project (or workspace). This is a design: no table is created and no code reads or writes it. Types: [`multi-owner-state.ts`](../../src/packages/quibo/src/sharing/multi-owner-state.ts).

## Single-owner default

Sharing is opt-in. With no sharing rows, everything belongs to the local owner, is private and has no presence, so no owner ID has to be configured and nothing changes.

## Rules

- `owner_id` is an opaque ID, stable per person across devices. It is not the `device_id` of session sync, and it should not be an email or other personal data.
- A ticket has one owner. Only that owner changes its sharing row; "multiple owners" means several people, each owning their own tickets in the same project.
- `visibility` is `private` (default) or `project` (other owners of the project can view it).
- Viewers cannot write. Sharing adds no ticket actions.
- Only the ticket is shared. Active view, pins, unread acks and layout stay per owner.
- Presence is a heartbeat per owner and device, every 20 s, and counts as live for 60 s by server time. It names a ticket only if that ticket has `project` visibility.

## Tables

```sql
CREATE TABLE quibo_ticket_sharing (
  project text NOT NULL,
  ticket text NOT NULL,
  owner_id text NOT NULL,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'project')),
  changed_at timestamptz NOT NULL,
  PRIMARY KEY (project, ticket)
);

CREATE TABLE quibo_presence (
  project text NOT NULL,
  owner_id text NOT NULL,
  device_id text NOT NULL,
  ticket text,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project, owner_id, device_id)
);
```

SQL `snake_case` columns map to `camelCase` fields (`owner_id` is `ownerId`). `readOnly` and `viewers` are derived when reading, not stored.

## Before building it

- **Access control.** `visibility` is only a filter until the database enforces it. Several people sharing one database need a role per owner and row-level security; a shared DSN with write access can read and change every row.
- **Session sync.** `quibo_session_sync` is keyed by `(project, kind, key)`, so two owners would overwrite each other. Add `owner_id text NOT NULL DEFAULT ''` to its primary key first; `''` is the single owner, so existing rows keep working.
