-- An owner's machine is for owners to delete, like the owner.
ALTER POLICY machines_remove ON machines USING (
  quibo_manages() AND (quibo_role() = 'owner' OR NOT EXISTS (
    SELECT 1 FROM members WHERE members.id = machines.owner_id AND members.role = 'owner')));

-- Policies cannot see the old row, so bringing back a removed member needs a trigger.
CREATE FUNCTION quibo_keep_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NOT NULL AND quibo_role() <> 'owner' THEN
    RAISE EXCEPTION 'only an owner can restore a removed member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_keep_removed BEFORE UPDATE ON members
  FOR EACH ROW WHEN (OLD.removed_at IS NOT NULL AND NEW.removed_at IS NULL)
  EXECUTE FUNCTION quibo_keep_removed();

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_keep_removed() SET search_path = %I, pg_temp', current_schema());
END $$;
