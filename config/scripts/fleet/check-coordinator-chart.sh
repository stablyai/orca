#!/usr/bin/env bash
# helm lint + the golden renders (single and HA) of the coordinator chart; --update rewrites them after an intended change.
set -euo pipefail
chart="$(cd "$(dirname "$0")/../../../resources/fleet/coordinator-chart" && pwd)"
values="$chart/ci/golden-values.yaml"
ha="$chart/ci/golden-values-ha.yaml"
helm lint --strict "$chart" -f "$values"
helm lint --strict "$chart" -f "$values" -f "$ha"
check() { # <golden file> <values...>
  local golden="$1" rendered
  shift
  rendered="$(helm template example "$chart" --namespace coordinators "$@")"
  if [ "${update:-}" = 1 ]; then
    printf '%s\n' "$rendered" >"$golden"
    echo "updated $golden"
  elif ! diff -u -B -Z "$golden" <(printf '%s\n' "$rendered"); then
    echo "The rendered chart differs from $golden; run $0 --update if the change is intended." >&2
    exit 1
  fi
}
[ "${1:-}" = "--update" ] && update=1
check "$chart/ci/golden-render.yaml" -f "$values"
check "$chart/ci/golden-render-ha.yaml" -f "$values" -f "$ha"
refuse() { # <what> <args...>: must not render
  local what="$1"
  shift
  if helm template example "$chart" -f "$values" "$@" >/dev/null 2>&1; then
    echo "rendered with $what" >&2
    exit 1
  fi
}
refuse "a tag instead of a digest" --set image.digest=latest
refuse "no service address" --set service.address=
refuse "a DNS name as service address" --set service.address=coordinator.example.com
refuse "HA without its replica store" --set ha.enabled=true
refuse "a pairing value that is not a bootstrap link" --set pairing.existingSecret= --set-string pairing.bootstrap=secret
# The link never shows in NOTES (they print on every helm status).
if helm install example "$chart" -f "$values" --dry-run=client --set-string pairing.bootstrap=orca://pair?bootstrap=eyJ2IjoxfQ --set pairing.existingSecret= 2>/dev/null | sed -n "/^NOTES:/,\$p" | grep -q "bootstrap="; then
  echo "NOTES print the pairing link" >&2
  exit 1
fi
# Never an empty image: Orca's repository by default, and without a digest the chart's appVersion as tag.
app=$(sed -n 's/^appVersion: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$chart/Chart.yaml")
if ! grep -q '^  repository: ghcr.io/stablyai/orca-worker$' "$chart/values.yaml" ||
  ! helm template example "$chart" -f "$values" --set image.digest= | grep -q "image: [^ @]*:$app$"; then
  echo "the default image is not ghcr.io/stablyai/orca-worker:<appVersion>" >&2
  exit 1
fi
echo "coordinator chart: lint and golden renders OK"
