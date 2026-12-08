# Knowledge engine

Owns Knowledge records, ontology, evidence, scanning/search, publication and
recovery, registry state, local Git history, and zero-model maintenance work.
The configuration and browsing panel lives in `examples/plugins/knowledge/`.

This is the first-party package-extraction stage, **not an independently
installed plugin backend**. The host still owns its existing worker bootstrap,
serialized request queue, atomic revocation, session identity/delegation, remote
routing, context delivery, source-file authority and native read-only opening.
There is no new plugin execution profile or permission layer.

Host consumers use the public `@orca/knowledge/engine`, `/codec`,
`/publication-request` and `/source` exports. Separate exports keep storage out of
the main-process graph when it needs only hashing or a request ID. Record/query
wire contracts remain in `src/shared/knowledge/` for compatibility in this stage.

## Build

From the Orca checkout, run `pnpm --filter @orca/knowledge build`. It emits CJS
bundles with their JavaScript dependencies included; runtime imports are Node
builtins. SQLite uses the host's existing `node:sqlite` implementation. The
package is typechecked by Orca's node project and its invariant tests run through
the existing test runner.

The build still includes existing private host filesystem/SQLite helpers and
shared contracts. This source package cannot yet be built independently of the
checkout. Those dependencies and separate-process cancellation must be resolved
before claiming a standalone plugin. Do not copy Orca internals or rely on its
node_modules in a separately installed package.

Storage formats, registry location, request IDs, journal receipts, evidence and
Git behavior are unchanged. No data migration is required for this extraction;
keep both the configured vault and the existing Knowledge state directory.
Disabling or uninstalling the panel must not delete either.
