-- A member's login signs every event it adds. The database owner is not subject to this.
DROP POLICY events_add ON events;
CREATE POLICY events_add ON events FOR INSERT WITH CHECK (
  (quibo_writes() OR quibo_runner_ticket(ticket_id))
  AND coalesce(author->>'memberId' = quibo_current_member(), false));

-- Only a person decides an approval. These are constraints so they bind the engine's login too.
ALTER TABLE approvals ADD COLUMN decided_by_kind text;
UPDATE approvals SET decided_by_kind = 'person' WHERE decision <> 'pending';
ALTER TABLE approvals ADD CONSTRAINT approvals_decided_by_person
  CHECK (decision = 'pending' OR decided_by_kind IS NOT DISTINCT FROM 'person');
ALTER TABLE events ADD CONSTRAINT events_approval_by_person
  CHECK (type <> 'approval.decided' OR author->>'kind' IS NOT DISTINCT FROM 'person');
