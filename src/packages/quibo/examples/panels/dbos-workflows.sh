#!/usr/bin/env bash
# Example panel in fixture mode: every value below is made up and no DBOS database is read.
# Copy to <hub>/panels/<name>.sh, then replace the sample output with your own queries.
set -euo pipefail

case "${1:-}" in
  --meta)
    cat <<'JSON'
{"label": "DBOS workflows (sample data)", "icon": "workflow", "poll": 5, "refresh": 60,
 "actions": [
   {"key": "retry", "label": "Retry", "scope": "row"},
   {"key": "cancel", "label": "Cancel", "scope": "row", "danger": true}
 ]}
JSON
    ;;
  --rows)
    # The plain form: key<TAB>cell<TAB>cell. ANSI red, yellow or green sets the row tone.
    row() { printf '%s\t\033[%sm%s\033[0m\t%s\t%s\n' "$1" "$2" "$3" "$4" "$1"; }
    row sample-wf-001 32 SUCCESS send_sample_report
    row sample-wf-002 33 PENDING sync_sample_orders
    row sample-wf-003 31 ERROR charge_sample_invoice
    ;;
  --data)
    cat <<'JSON'
{"source": "SAMPLE DATA - not a real database", "success": 1, "pending": 1, "error": 1,
 "queues": [
   {"queue": "sample-default", "enqueued": 4, "running": 2},
   {"queue": "sample-billing", "enqueued": 0, "running": 1, "tone": "warning"}
 ]}
JSON
    ;;
  --fetch)
    # Put slow queries here and cache them for --rows and --data. Sample data needs none.
    ;;
  --run)
    # $2 is the declared action key, $3 the row key. Pass them as arguments, never through eval.
    case "${2:-}" in
      retry | cancel) printf 'Sample only: %s did nothing to %s\n' "$2" "${3:-}" ;;
      *) echo 'unknown action' >&2; exit 2 ;;
    esac
    ;;
  *)
    echo "usage: $0 --meta|--rows|--data|--fetch|--run <action> <row>" >&2
    exit 2
    ;;
esac
