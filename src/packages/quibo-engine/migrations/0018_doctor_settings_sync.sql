CREATE TRIGGER doctor_settings_capture AFTER INSERT OR UPDATE ON doctor_settings
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();

-- A cap set before this migration was never queued.
INSERT INTO outbox (change_id, table_name, new_row)
SELECT gen_random_uuid()::text, 'doctor_settings', to_jsonb(d)
FROM doctor_settings d
WHERE EXISTS (SELECT 1 FROM sync_state);
