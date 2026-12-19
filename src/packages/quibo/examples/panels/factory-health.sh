#!/usr/bin/env bash
# Example panel in fixture mode: every value below is made up.
# Copy to <hub>/panels/<name>.sh, then replace the sample output with your own commands.
set -euo pipefail

case "${1:-}" in
  --meta)
    # A panel whose --fetch costs money adds "cost", so it is only fetched on request.
    cat <<'JSON'
{"label": "Factory health (sample data)", "icon": "activity", "poll": 5, "refresh": 60,
 "actions": [
   {"key": "details", "label": "Show details", "scope": "row"},
   {"key": "recheck", "label": "Run health check", "scope": "panel"}
 ]}
JSON
    ;;
  --rows)
    cat <<'JSON'
{"columns": ["Service", "Status", "Last heartbeat"],
 "rows": [
   {"key": "sample-coordinator", "cells": ["sample-coordinator", "healthy", "12s ago"], "tone": "success"},
   {"key": "sample-worker", "cells": ["sample-worker", "slow", "4m ago"], "tone": "warning"},
   {"key": "sample-tester", "cells": ["sample-tester", "down", "2h ago"], "tone": "danger"}
 ]}
JSON
    ;;
  --data)
    # Numbers become counters, other values fields, objects sections and arrays tables.
    cat <<'JSON'
{"source": "SAMPLE DATA - not a real factory", "healthy": 1, "slow": 1, "down": 1,
 "queue": {"waiting": 3, "oldest": "9m"}}
JSON
    ;;
  --fetch)
    # Put slow collection here and cache it for --rows and --data. Sample data needs none.
    ;;
  --run)
    # $2 is the declared action key, $3 the row key (empty for panel actions). Never eval either.
    case "${2:-}" in
      details) printf 'Sample only: no details exist for %s\n' "${3:-}" ;;
      recheck) echo 'Sample only: nothing was checked' ;;
      *) echo 'unknown action' >&2; exit 2 ;;
    esac
    ;;
  *)
    echo "usage: $0 --meta|--rows|--data|--fetch|--run <action> <row>" >&2
    exit 2
    ;;
esac
