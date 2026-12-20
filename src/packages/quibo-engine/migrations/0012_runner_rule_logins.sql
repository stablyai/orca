-- Runner rules say where code and secrets go, so only owners and admins write them.
DROP POLICY overrides_write ON ticket_overrides;
CREATE POLICY overrides_write ON ticket_overrides USING (quibo_manages())
  WITH CHECK (quibo_manages() AND (set_by IS NULL OR set_by = quibo_current_member()));

DROP POLICY allowances_write ON machine_allowances;
CREATE POLICY allowances_write ON machine_allowances USING (quibo_manages())
  WITH CHECK (quibo_manages() AND (allowed_by IS NULL OR allowed_by = quibo_current_member()));
-- Whoever wins the claim spends the allowance, once.
CREATE POLICY allowances_spend ON machine_allowances FOR UPDATE
  USING (quibo_writes() AND used_at IS NULL)
  WITH CHECK (quibo_writes() AND used_at IS NOT NULL);

-- Policies cannot compare old and new rows, so a spender is held to used_at here.
CREATE FUNCTION quibo_keep_allowance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NOT NULL AND NOT quibo_manages()
      AND (NEW.ticket_id, NEW.machine_id, NEW.allowed_by, NEW.allowed_at)
        IS DISTINCT FROM (OLD.ticket_id, OLD.machine_id, OLD.allowed_by, OLD.allowed_at) THEN
    RAISE EXCEPTION 'only an owner or admin can change an allowance'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER machine_allowances_keep BEFORE UPDATE ON machine_allowances
  FOR EACH ROW EXECUTE FUNCTION quibo_keep_allowance();

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_keep_allowance() SET search_path = %I, pg_temp',
    current_schema());
END $$;
