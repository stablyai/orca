# CI runners

All workflows run on free GitHub-hosted standard runners: the repository is
public and the Enterprise plan allows 1,000 concurrent jobs (50 macOS).

PR checks, macOS/Linux/Windows builds (including adhoc, hourly, and release
packaging), template qualification, node-server lanes, and benchmarks run
entirely on GitHub-hosted `ubuntu-*`, `macos-15`, `macos-15-intel`, and
`windows-2022` runners. macOS packaging (`adhoc-mac-build.yml`,
`hourly-mac-build.yml`, and `release-mac-build.yml`) splits architectures across
native `macos-15` (`arm64`) and `macos-15-intel` (`x64`) runners so `afterPack`
boots each packaged terminal host natively and notarization runs in parallel; an
`ubuntu-24.04` job merges both slices into `latest-mac.yml`.

Unit tests run as 12 shards on `ubuntu-24.04-arm`; `ORCA_UNIT_FULL_SHARD_COUNT`
tunes the count. Preflight (lint and typecheck) also runs on hosted ARM: shards,
packaging and the layout oracle do not wait for it, so its slower runner stays
off the gate's critical path. The layout oracle and advisory e2e lanes run on
`ubuntu-24.04`. Git compatibility runs one Git version per hosted job: three
lanes sharing one 4-vCPU runner pushed real-Git tests past their timeouts.

Keep matrix platform keys separate from runner labels: platform keys select
native slots, architectures, cache identities, and upload conditions.

## Cache stores

All jobs share GitHub's Actions cache store. Native module keys include the OS
image (and architecture for per-arch macOS packaging jobs), so a hosted
`ubuntu-22.04` consumer needs a hosted `ubuntu-22.04` warm leg.

GitHub's Actions cache is capped at 10 GB per repository and evicts the least
recently used entries first. Seed shared caches from `main`; avoid per-PR saves
of large or single-use artifacts, and prefer the lookup-only and restore-only
patterns in `.github/actions`.

## Production signing

SignPath requires every job in the signing workflow to use GitHub-hosted runners,
including jobs inside reusable workflows. `release-cut.yml` runs template
qualification, dependency security, and shared JavaScript compilation on
GitHub-hosted runners, and dispatches `release-mac-build.yml` with exact-run
identity checks and publication gates.

## Platform exceptions

- Windows signing and its rehearsal stay on GitHub-hosted runners for SignPath provenance.
- Linux libc qualification keeps its pinned manylinux and Alpine containers.

Signing requirements: <https://docs.signpath.io/trusted-build-systems/github>.
