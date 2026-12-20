-- A login demoted to viewer while offline must still record what sync refused.
CREATE POLICY applied_read ON applied_changes FOR SELECT USING (quibo_reads());
CREATE POLICY applied_refused ON applied_changes FOR INSERT WITH CHECK (quibo_reads());
CREATE POLICY events_refused ON events FOR INSERT WITH CHECK (
  quibo_reads() AND type LIKE '%.conflict'
  AND coalesce(author->>'memberId' = quibo_current_member(), false));
