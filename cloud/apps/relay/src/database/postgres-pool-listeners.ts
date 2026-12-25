import type pg from 'pg'

// Keep a listener across pg-pool checkout/release listener swaps so no error gap can crash the process; checked-out/idle listeners own logging.
export function keepPostgresClientErrorsHandled(pool: Pick<pg.Pool, 'on'>): void {
  pool.on('connect', (client) => {
    client.on('error', () => undefined)
  })
}

// URL options can override pool defaults; report effective idle timeout without reading/logging the URL.
export function reportPostgresIdleSessionTimeoutOnce(pool: Pick<pg.Pool, 'on'>): void {
  let reported = false
  pool.on('connect', (client) => {
    if (reported) {
      return
    }
    reported = true
    client
      .query("SELECT current_setting('idle_session_timeout') AS value")
      .then((result: pg.QueryResult) => {
        console.log(
          JSON.stringify({
            event: 'orca_relay_postgres_session_settings',
            idleSessionTimeout: String(result.rows[0]?.value)
          })
        )
      })
      .catch(() => undefined)
  })
}

export function absorbPostgresIdleClientErrors(pool: Pick<pg.Pool, 'on'>): void {
  pool.on('error', () => {
    // Why: node-postgres removes failed idle clients itself; leaving `error`
    // unhandled would crash the cell and turn a SQL outage into autoheal churn.
    console.warn('[orca-relay] idle PostgreSQL client failed')
  })
}
