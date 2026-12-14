#!/usr/bin/env bash
# helm lint + the golden render of the worker pool chart; --update rewrites the golden after an intended change.
set -euo pipefail
chart="$(cd "$(dirname "$0")/../../../resources/fleet/worker-pool-chart" && pwd)"
golden="$chart/ci/golden-render.yaml"
values="$chart/ci/golden-values.yaml"
helm lint --strict "$chart" -f "$values"
helm lint --strict "$chart" -f "$values" --set mode=on-demand --set-string join.managerLink=link \
  --set namespace.create=true --set manager.admissionPolicy.enabled=true
rendered="$(helm template example "$chart" --namespace workers -f "$values")"
if [ "${1:-}" = "--update" ]; then
  printf '%s\n' "$rendered" >"$golden"
  echo "updated $golden"
  exit 0
fi
if ! diff -u "$golden" <(printf '%s\n' "$rendered"); then
  echo "The rendered chart differs from ci/golden-render.yaml; run $0 --update if the change is intended." >&2
  exit 1
fi
# Refusals that keep the link and tags out: a tag instead of a digest must not render.
if helm template example "$chart" -f "$values" --set image.digest=latest >/dev/null 2>&1; then
  echo "a tag-only image rendered" >&2
  exit 1
fi
# A credential gateway egress rule names its port.
if helm template example "$chart" -f "$values" --set networkPolicy.credentialGateway.port=0 >/dev/null 2>&1; then
  echo "a credential gateway egress rule rendered without a port" >&2
  exit 1
fi
# The NetworkPolicy is on by default and must not stop an on-demand pool from rendering.
if ! helm template example "$chart" -f "$values" --set mode=on-demand --set-string join.managerLink=link >/dev/null; then
  echo "an on-demand pool with the default NetworkPolicy did not render" >&2
  exit 1
fi
# Never an empty image: Orca's repository by default, and without a digest the chart's appVersion as tag.
app=$(sed -n 's/^appVersion: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$chart/Chart.yaml")
if ! grep -q '^  repository: ghcr.io/stablyai/orca-worker$' "$chart/values.yaml" ||
  ! helm template example "$chart" -f "$values" --set image.digest= | grep -q "image: [^ @]*:$app$"; then
  echo "the default image is not ghcr.io/stablyai/orca-worker:<appVersion>" >&2
  exit 1
fi
echo "worker pool chart: lint and golden render OK"
