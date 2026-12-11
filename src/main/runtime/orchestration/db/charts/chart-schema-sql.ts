export const CHART_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS orchestration_charts (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    shape TEXT NOT NULL CHECK(shape IN ('hierarchy','pipeline')),
    blueprint_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orchestration_run_blueprints (
    run_id TEXT PRIMARY KEY,
    chart_id TEXT,
    chart_name TEXT NOT NULL,
    shape TEXT NOT NULL CHECK(shape IN ('hierarchy','pipeline')),
    blueprint_json TEXT NOT NULL,
    launch_worktree_id TEXT,
    stopped_at TEXT,
    stop_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orchestration_seat_bindings (
    run_id TEXT NOT NULL,
    seat_id TEXT NOT NULL,
    task_id TEXT,
    dispatch_id TEXT,
    agent_handle TEXT,
    orca_session_id TEXT,
    status TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (run_id, seat_id)
  );

  CREATE TABLE IF NOT EXISTS orchestration_chart_refusals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    from_seat_id TEXT,
    to_seat_id TEXT,
    from_handle TEXT NOT NULL,
    to_handle TEXT NOT NULL,
    attempted_action TEXT NOT NULL,
    expected_route TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orchestration_pipeline_stage_state (
    run_id TEXT NOT NULL,
    edge_id TEXT NOT NULL,
    trigger_dispatch_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('advanced','rejected','escalated')),
    reject_count INTEGER NOT NULL DEFAULT 0,
    gate_id TEXT,
    launch_status TEXT NOT NULL DEFAULT 'launched' CHECK(launch_status IN ('pending','launched','failed')),
    launch_error TEXT,
    deferred_action TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (run_id, edge_id, trigger_dispatch_id)
  );

  CREATE INDEX IF NOT EXISTS idx_orchestration_charts_slug
    ON orchestration_charts(slug);

  CREATE INDEX IF NOT EXISTS idx_chart_refusals_run_created
    ON orchestration_chart_refusals(run_id, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_seat_bindings_dispatch
    ON orchestration_seat_bindings(dispatch_id);

  CREATE INDEX IF NOT EXISTS idx_seat_bindings_handle
    ON orchestration_seat_bindings(run_id, agent_handle);

  CREATE INDEX IF NOT EXISTS idx_seat_bindings_session
    ON orchestration_seat_bindings(run_id, orca_session_id);

  CREATE INDEX IF NOT EXISTS idx_pipeline_stage_run_edge
    ON orchestration_pipeline_stage_state(run_id, edge_id);
`
