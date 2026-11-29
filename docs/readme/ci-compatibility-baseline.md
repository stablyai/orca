# Kairo CI compatibility baseline

Kairo ships its own application identity but has no independent stable release tags yet.
The cross-version wire gates need a real previous build, so they pin one immutable commit
instead of skipping the check or inventing a tag.

## Current baseline

`KAIRO_INITIAL_COMPATIBILITY_BASELINE` in
`config/scripts/release/versioning/stable-release-tags.mjs` is the inherited v1.4.214
release commit (`7468e9cccb35a8494f76dc95a37627121113ee80`). It is the last stable build
before Kairo's identity fork, so it is the upgrade peer real users can come from.

This commit is a **protocol and wire compatibility peer**. It is not Kairo's product
version and it is not an Orca plugin-host version. Kairo keeps its own `package.json`
version independently.

Both the daemon protocol crossing gate and the cross-version checkout harness resolve in
this order:

1. `ORCA_CROSS_VERSION_BASELINE_REF`, when explicitly set.
2. The newest local stable tag matching `vX.Y.Z`.
3. The immutable baseline commit above.

The workspace-identity downgrade test also imports the same release commit as its frozen
older reader.

## Transition after the first release

When Studio Saelix publishes the first independent Kairo release:

1. Create an annotated `vX.Y.Z` tag on the released `main` commit; do not reuse an
   inherited Orca tag.
2. Keep `actions/checkout` at `fetch-depth: 0` in the cross-version job so the tag is
   visible.
3. The resolver then selects the newest Kairo tag automatically; the fallback only
   applies to a checkout with no stable tags.

Do not move or fabricate tags to make the gate pass. If a release must be excluded, fix
the resolver with an explicit immutable ref rather than deleting the compatibility check.
