#!/usr/bin/env bash
# helm lint + the golden renders (fixed and on-demand) of the worker pool chart; --update rewrites them after an intended change.
set -euo pipefail
chart="$(cd "$(dirname "$0")/../../../resources/fleet/worker-pool-chart" && pwd)"
values="$chart/ci/golden-values.yaml"
onDemand="$chart/ci/golden-values-on-demand.yaml"
helm lint --strict "$chart" -f "$values"
helm lint --strict "$chart" -f "$values" -f "$onDemand"
check() { # <golden file> <values...>
  local golden="$1" rendered
  shift
  rendered="$(helm template example "$chart" --namespace workers "$@")"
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
check "$chart/ci/golden-render-on-demand.yaml" -f "$values" -f "$onDemand"
[ "${update:-}" = 1 ] && exit 0
# helm upgrade --reuse-values keeps an older release's values, without the keys added since: a chart whose
# values.yaml holds only those must render exactly as with values.yaml's defaults.
old="$chart/ci/old-release-values.yaml"
reused="$(mktemp -d)"
trap 'rm -rf "$reused"' EXIT
cp -R "$chart/." "$reused"
cp "$old" "$reused/values.yaml"
for mode in fixed on-demand; do
  set -- --set mode="$mode" --set-string join.managerLink=link
  if ! diff -u <(helm template example "$chart" --namespace workers -f "$old" "$@") \
    <(helm template example "$reused" --namespace workers "$@"); then
    echo "a $mode release with an older chart's values does not render as with values.yaml's defaults" >&2
    exit 1
  fi
done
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
# The admission policy refuses hostPath, so an extra hostPath volume must not render with it.
if helm template example "$chart" -f "$values" -f "$onDemand" --set 'extraVolumes[0].name=host' \
  --set 'extraVolumes[0].hostPath.path=/' >/dev/null 2>&1; then
  echo "an extra hostPath volume rendered with the admission policy" >&2
  exit 1
fi
# With the API server named, the manager's egress is limited to the members' rules plus the API.
if ! helm template example "$chart" -f "$values" -f "$onDemand" --set networkPolicy.apiServerCIDR=10.0.0.5/32 \
  -s templates/networkpolicy.yaml | grep -q 'cidr: 10.0.0.5/32'; then
  echo "the manager NetworkPolicy does not allow the named API server" >&2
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
