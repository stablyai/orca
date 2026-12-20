-- Sync may delete a local row central refused. Central has no sync_state, so it stays append only.
CREATE OR REPLACE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('quibo.applying', true) = 'on' THEN
    IF EXISTS (SELECT 1 FROM sync_state) THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append only', TG_TABLE_NAME;
END $$;
