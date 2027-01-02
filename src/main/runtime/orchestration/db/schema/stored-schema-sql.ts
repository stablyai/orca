/** SQLite stores schema objects without their trailing terminator or whitespace. */
export function storedSchemaSql(sql: string | null | undefined): string {
  return (sql ?? '').replace(/[\s;]+$/, '')
}
