// Indexed side table of unsettled outgoing bot questions/handoffs so handover checks never scan message history.
const OPEN_PURPOSES = "('question', 'handoff')"

export const OPEN_BOT_REQUESTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS open_bot_requests (
  from_handle TEXT NOT NULL,
  message_id TEXT NOT NULL,
  PRIMARY KEY (from_handle, message_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_open_bot_requests_msg
  ON open_bot_requests(message_id);
CREATE TABLE IF NOT EXISTS open_bot_requests_meta (
  backfilled INTEGER PRIMARY KEY CHECK (backfilled = 1)
) WITHOUT ROWID;
INSERT OR IGNORE INTO open_bot_requests(from_handle, message_id)
SELECT m.from_handle, br.message_id
  FROM bot_requests AS br
  JOIN messages AS m ON m.id = br.message_id
 WHERE NOT EXISTS (SELECT 1 FROM open_bot_requests_meta)
   AND br.purpose IN ${OPEN_PURPOSES}
   AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes AS o WHERE o.message_id = br.message_id);
INSERT OR IGNORE INTO open_bot_requests_meta(backfilled) VALUES (1);

CREATE TRIGGER IF NOT EXISTS trg_open_bot_requests_req_ins
AFTER INSERT ON bot_requests
WHEN NEW.purpose IN ${OPEN_PURPOSES}
  AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = NEW.message_id)
BEGIN
  INSERT OR IGNORE INTO open_bot_requests(from_handle, message_id)
  SELECT m.from_handle, NEW.message_id FROM messages AS m WHERE m.id = NEW.message_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_open_bot_requests_msg_ins
AFTER INSERT ON messages
WHEN NEW.type IN ${OPEN_PURPOSES}
  AND EXISTS (SELECT 1 FROM bot_requests WHERE message_id = NEW.id AND purpose IN ${OPEN_PURPOSES})
  AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = NEW.id)
BEGIN
  INSERT OR IGNORE INTO open_bot_requests(from_handle, message_id)
  VALUES (NEW.from_handle, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_open_bot_requests_outcome_ins
AFTER INSERT ON bot_request_outcomes
BEGIN
  DELETE FROM open_bot_requests WHERE message_id = NEW.message_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_open_bot_requests_req_del
AFTER DELETE ON bot_requests
BEGIN
  DELETE FROM open_bot_requests WHERE message_id = OLD.message_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_open_bot_requests_msg_del
AFTER DELETE ON messages
BEGIN
  DELETE FROM open_bot_requests WHERE message_id = OLD.id;
END;
`
