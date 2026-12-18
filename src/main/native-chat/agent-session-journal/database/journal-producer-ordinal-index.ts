/** One subagent's rows of a kind in order, so a helper's rebuild pages through its own rows
 *  without rescanning them. Added without a user_version change, as the async-question indexes
 *  are: an older build still opens the journal, and SQLite keeps it current for its writes too. */
export const JOURNAL_PRODUCER_ORDINAL_INDEX = `CREATE INDEX IF NOT EXISTS journal_items_producer_ordinal
  ON journal_items(session_id,epoch,producer_agent_id,kind,ordinal)
  WHERE hidden=0 AND producer_agent_id IS NOT NULL;`
