export function pendingQuestionIdSql(dispatchIdSql: string): string {
  return `(SELECT q.message_id FROM question_threads q
            WHERE q.dispatch_id = ${dispatchIdSql} AND q.status = 'pending'
            ORDER BY q.rowid DESC LIMIT 1)`
}
