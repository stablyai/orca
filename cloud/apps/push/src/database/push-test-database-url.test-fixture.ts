import pg from 'pg'

// Tests create, empty and drop, and a proxy can put a live server on any local port. So the name has
// to say "test" too. Read as the driver reads it, before anything connects.
export function pushTestDatabaseUrl(url: string | undefined): string | undefined {
  if (!url) {
    return undefined
  }
  const { host, database } = new pg.Client({ connectionString: url })
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) || !database?.endsWith('_test')) {
    throw new Error('push_tests_need_a_local_database_named_test')
  }
  return url
}
