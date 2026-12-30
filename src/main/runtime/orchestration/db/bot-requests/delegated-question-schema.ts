// Schema for the delegated_questions table in orchestration.db (keeps bot-items.sqlite write_floor untouched).

export const DELEGATED_QUESTION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS delegated_questions (
  id                    TEXT PRIMARY KEY,
  origin_item_uid       TEXT NOT NULL,
  origin_item_number    INTEGER NOT NULL,
  origin_bot_id         TEXT NOT NULL,
  origin_chat_id        TEXT NOT NULL,
  origin_handoff_id     TEXT,
  dedupe_key            TEXT NOT NULL,
  goal                  TEXT NOT NULL,
  blocker               TEXT NOT NULL,
  ask_json              TEXT,
  images_json           TEXT,
  hop_notes_json        TEXT NOT NULL DEFAULT '[]',
  status                TEXT NOT NULL CHECK(status IN (
                          'routing',
                          'answered_by_bot',
                          'escalated_needs_you',
                          'answered_by_owner',
                          'canceled'
                        )),
  current_bot_id        TEXT,
  current_chat_id       TEXT,
  current_handoff_id    TEXT,
  current_message_id    TEXT,
  visited_bots_json     TEXT NOT NULL,
  visited_handoffs_json TEXT NOT NULL,
  hop_count             INTEGER NOT NULL DEFAULT 0,
  needs_you_item_uid    TEXT,
  needs_you_event_id    INTEGER,
  escalation_reason     TEXT,
  answer_source         TEXT CHECK(answer_source IN ('bot', 'owner')),
  answer_bot_id         TEXT,
  answer_body           TEXT,
  answer_delivered_at   TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_delegated_questions_open_dedupe
  ON delegated_questions(origin_item_uid, dedupe_key)
  WHERE status IN ('routing', 'escalated_needs_you');

CREATE INDEX IF NOT EXISTS idx_delegated_questions_current_msg
  ON delegated_questions(current_message_id)
  WHERE current_message_id IS NOT NULL AND status = 'routing';

CREATE INDEX IF NOT EXISTS idx_delegated_questions_origin_open
  ON delegated_questions(origin_item_uid)
  WHERE status IN ('routing', 'escalated_needs_you');

CREATE INDEX IF NOT EXISTS idx_delegated_questions_origin_bot_open
  ON delegated_questions(origin_bot_id)
  WHERE status IN ('routing', 'escalated_needs_you');
`
