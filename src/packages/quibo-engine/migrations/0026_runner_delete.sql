-- Deleting a ticket is an event, so a runner could otherwise delete the ticket it only reports on.
CREATE POLICY events_delete_writer ON events AS RESTRICTIVE FOR INSERT
  WITH CHECK (type <> 'ticket.deleted' OR quibo_writes());
