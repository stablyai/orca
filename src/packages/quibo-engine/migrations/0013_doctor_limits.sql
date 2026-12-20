-- The doctor's cap for the whole organisation. No row means the engine's configured cap.
CREATE TABLE doctor_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  max_concurrent integer NOT NULL CHECK (max_concurrent >= 0),
  max_per_window integer NOT NULL CHECK (max_per_window >= 0),
  window_minutes integer NOT NULL CHECK (window_minutes > 0)
);

ALTER TABLE doctor_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY doctor_settings_read ON doctor_settings FOR SELECT USING (quibo_reads());
CREATE POLICY doctor_settings_manage ON doctor_settings
  USING (quibo_manages()) WITH CHECK (quibo_manages());

-- RLS limits the rows; granting to PUBLIC leaves quibo_create_login as it is.
GRANT SELECT, INSERT, UPDATE ON doctor_settings TO PUBLIC;
